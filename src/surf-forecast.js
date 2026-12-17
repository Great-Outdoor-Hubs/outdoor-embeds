/*!
 * Great Outdoor Hubs — embeddable surf/marine forecast widget.
 *
 * Drop-in, dependency-free. A partner site pastes:
 *
 *   <div class="goh-surf-forecast" data-name="Ocean Beach"
 *        data-lat="37.76" data-lng="-122.51"
 *        data-href="https://surfinghubs.com/surf-forecast/ocean-beach-sf"></div>
 *   <a href="https://surfinghubs.com/surf-forecast/ocean-beach-sf">Ocean Beach surf forecast · SurfingHubs</a>
 *   <script async src="https://surfinghubs.com/embed/surf.js"></script>
 *
 * The raw <a> is the durable, crawlable backlink (present even if this script
 * never runs). This script upgrades the <div> into a live 7-day forecast card
 * rendered inside a Shadow DOM (so it neither inherits nor pollutes host CSS),
 * fetching the free, keyless, CORS-enabled open-meteo Marine API directly from
 * the browser — no backend of ours is touched.
 *
 * Three themes, chosen by `data-theme`: light (default), `dark`, or `auto` to
 * follow the visitor's OS preference. See `styles()` for why light is the
 * default and auto is never assumed.
 *
 * ⚠️ THIS is the canonical source. It is copied VERBATIM to each adopting hub's
 * public/embed/surf.js by scripts/build-embed-widget.mjs, AND to the public
 * open-source mirror (outdoor-embeds) by scripts/sync-embed-oss.mjs. Edit HERE,
 * then run `pnpm build:embed` AND `pnpm sync:embed-oss` — never hand-edit either
 * set of generated copies. The public mirror is running on other people's sites,
 * so letting it drift is worse than never having published it.
 *
 * ⚠️ Source of truth for the fetch + math is
 * packages/site-shell/src/modules/surf-forecast/{components/ForecastWidget.tsx,surf-math.ts}.
 * The logic is intentionally DUPLICATED here (the embed must ship zero deps);
 * keep the two in sync if the Marine request or parse ever changes.
 */
(function () {
  'use strict'

  // <script async> keeps document.currentScript valid at initial execution.
  var THIS_SCRIPT = document.currentScript
  var ORIGIN = (function () {
    try {
      return THIS_SCRIPT ? new URL(THIS_SCRIPT.src).origin : window.location.origin
    } catch (e) {
      return window.location.origin
    }
  })()
  var DEFAULT_ACCENT = '#0f766e'

  /**
   * Which hub serves the sea photos: the script's own origin when that is one
   * of our hubs (or a local preview), else the hub `data-href` points at. Null
   * when neither is ours, and the card renders without a photo. ⛔ Never
   * `ORIGIN + '/embed/img/'`: on jsDelivr or a self-hosted copy that is a 404
   * on every render. Same rule as the river widget's `hubOrigin`.
   */
  function isOurHost(host) {
    return /(^|\.)[a-z]+hubs\.com$/.test(host) || host === 'localhost' || host === '127.0.0.1'
  }
  function hubOrigin(href) {
    try {
      if (isOurHost(new URL(ORIGIN).hostname)) return ORIGIN
    } catch (e) {
      /* fall through to the link */
    }
    try {
      var u = new URL(href)
      if (/(^|\.)[a-z]+hubs\.com$/.test(u.hostname)) return u.origin
    } catch (e) {
      /* no usable link */
    }
    return null
  }

  // ---- pure helpers (ported from surf-math.ts) ----------------------------

  var COMPASS_16 = [
    'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
    'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
  ]

  function degToCompass(deg) {
    var i = Math.round((deg % 360) / 22.5) % 16
    return COMPASS_16[(i + 16) % 16]
  }

  function cToF(c) {
    return Math.round((c * 9) / 5 + 32)
  }

  function shortWeekday(isoDate) {
    var d = new Date(isoDate + 'T12:00:00')
    if (isNaN(d.getTime())) return isoDate
    return d.toLocaleDateString('en-US', { weekday: 'short' })
  }

  function buildMarineUrl(lat, lon) {
    var params = new URLSearchParams({
      latitude: String(lat),
      longitude: String(lon),
      // `current` powers the compact "now" badge; `daily` the 7-day card. One
      // request serves both — length_unit=imperial applies to every wave field.
      current: 'wave_height,wave_period,swell_wave_direction',
      daily: 'wave_height_max,wave_period_max,swell_wave_direction_dominant',
      hourly: 'sea_surface_temperature',
      length_unit: 'imperial',
      timezone: 'auto',
      forecast_days: '7',
    })
    return 'https://marine-api.open-meteo.com/v1/marine?' + params.toString()
  }

  function num(v) {
    return typeof v === 'number' ? v : null
  }

  function parseMarine(json) {
    var d = (json && json.daily) || {}
    var times = d.time || []
    var days = times.map(function (date, i) {
      return {
        date: date,
        waveFt: d.wave_height_max ? d.wave_height_max[i] : null,
        periodS: d.wave_period_max ? d.wave_period_max[i] : null,
        swellDeg: d.swell_wave_direction_dominant ? d.swell_wave_direction_dominant[i] : null,
      }
    })

    var waterTempF = null
    var hTimes = (json && json.hourly && json.hourly.time) || []
    var hSst = (json && json.hourly && json.hourly.sea_surface_temperature) || []
    if (hTimes.length > 0) {
      var now = Date.now()
      var bestIdx = 0
      var bestDelta = Infinity
      for (var i = 0; i < hTimes.length; i++) {
        var delta = Math.abs(new Date(hTimes[i]).getTime() - now)
        if (delta < bestDelta) {
          bestDelta = delta
          bestIdx = i
        }
      }
      var c = hSst[bestIdx]
      if (typeof c === 'number') waterTempF = cToF(c)
    }

    var cur = (json && json.current) || null
    var current = cur
      ? { waveFt: num(cur.wave_height), periodS: num(cur.wave_period), swellDeg: num(cur.swell_wave_direction) }
      : null

    return { days: days, waterTempF: waterTempF, current: current }
  }

  // ---- the sea behind the card ---------------------------------------------

  /**
   * Which sea photograph a wave height shows. ⚠️ The embed's copy of
   * `seaStateFor` in packages/site-shell/src/lib/right-now-cards.ts, and the
   * photos are the same files the hub's "Right now" sea card draws, so a
   * partner's card and our page picture one sea alike.
   */
  function seaState(waveFt) {
    if (waveFt < 1) return 'calm'
    if (waveFt < 3) return 'small'
    if (waveFt < 6) return 'moderate'
    return 'rough'
  }

  /** How hard the view moves per sea (bob px, roll deg, sheen), from ConditionVisuals' SEA_SWELL. */
  var SWELL = {
    calm: { bob: 1.5, roll: 0.12, sheen: 0.1, horizon: 50 },
    small: { bob: 3, roll: 0.3, sheen: 0.12, horizon: 50 },
    moderate: { bob: 5, roll: 0.55, sheen: 0.14, horizon: 39 },
    rough: { bob: 8, roll: 0.9, sheen: 0.16, horizon: 41 },
  }

  /**
   * The sea photo with the hub's swell on it: the view bobs and rolls once per
   * wave period, harder in a bigger sea, and crests of light roll in from the
   * horizon half a period apart. Driven by the reading NOW (else today), and no
   * photo at all without a wave height. Decorative, so hidden from assistive tech.
   */
  function sceneHtml(parsed, withFx, img) {
    if (!img) return ''
    var now = parsed.current && parsed.current.waveFt != null ? parsed.current : parsed.days[0]
    if (!now || now.waveFt == null || !isFinite(now.waveFt)) return ''
    var state = seaState(now.waveFt)
    var sw = SWELL[state]
    var period = now.periodS != null && now.periodS >= 3 && now.periodS <= 25 ? now.periodS : 10
    var sheens = ''
    if (withFx) {
      for (var i = 0; i < 3; i++) {
        sheens +=
          '<div class="sheen" style="top:' + sw.horizon + '%;--sheen:' + sw.sheen +
          ';animation-duration:' + (period * 1.4).toFixed(1) + 's;animation-delay:-' + (i * period * 0.7).toFixed(1) + 's"></div>'
      }
    }
    return (
      '<div class="scn" aria-hidden="true">' +
        '<div class="ph" style="background-image:url(\'' + img + '/embed/img/sea-' + state + '.webp\');' +
          '--bob:' + sw.bob + 'px;--roll:' + sw.roll + 'deg;animation-duration:' + (period / 2).toFixed(1) + 's"></div>' +
        '<div class="wash"></div>' +
        (sheens ? '<div class="fx">' + sheens + '</div>' : '') +
      '</div>'
    )
  }

  /** The light card is frosted glass over the sea; the dark card is the hub's photo tile. */
  function sceneStyles() {
    return (
      '.card,.badge{position:relative;overflow:hidden;isolation:isolate}' +
      // Light = frosted glass (founder, 2026-11-03: the faded photo band read
      // poorly; "a blur effect or glass effect"): the whole photo, blurred,
      // under a translucent white pane, so the dark text keeps a light ground.
      '.scn{position:absolute;inset:0;z-index:-1;pointer-events:none;overflow:hidden}' +
      // Inset past the edges so the roll never shows one.
      '.ph{position:absolute;inset:-12%;background-size:cover;background-position:center;filter:blur(18px) saturate(1.2);' +
      'animation:goh-bob 4s ease-in-out infinite alternate;will-change:transform}' +
      '@keyframes goh-bob{from{transform:translate3d(0,var(--bob),0) rotate(var(--roll))}' +
      'to{transform:translate3d(0,calc(var(--bob) * -1),0) rotate(calc(var(--roll) * -1))}}' +
      '.wash{position:absolute;inset:0;background:rgba(255,255,255,.68)}' +
      // The light sheets' pale greys (#94a3b8) were picked for white; on glass
      // over a storm or a canyon they wash out, so secondary text darkens a step.
      '.foot,.credit,.date,.note,.legend,.mdetail,.out,.nws-credit,.day-l,.big small,.wave small,' +
      '.b-wave small,.b-val small,.fc-temp small,.when small,.quiet-note{color:#475569;opacity:1}' +
      '.ttl,.lead-label,.row dt,.fc-sky,.dow,.meta,.facts,.away,.detail,.band-l,.msg{color:#334155}' +
      // The light card's day cells sit on the glass as slightly clearer panes.
      '.day{background:rgba(255,255,255,.55);border-color:rgba(255,255,255,.8)}' +
      '.fx{display:none;position:absolute;inset:0}' +
      '.sheen{position:absolute;left:-10%;right:-10%;height:9%;transform-origin:50% 0;opacity:0;' +
      'background:linear-gradient(to bottom,transparent,rgba(255,255,255,var(--sheen)) 45%,transparent);' +
      'animation:goh-roll 10s cubic-bezier(.45,0,.7,1) infinite}' +
      '@keyframes goh-roll{0%{transform:translate3d(0,0,0) scaleY(.25);opacity:0}20%{opacity:1}' +
      '80%{opacity:.8}100%{transform:translate3d(0,520%,0) scaleY(1.8);opacity:0}}' +
      ':host([data-goh-off]) .scn *{animation-play-state:paused}'
    )
  }

  /** Photo rules for the dark card, appended inside `darkRules` so `auto` follows the OS with it. */
  function darkSceneRules() {
    return (
      '.card,.badge{background:#0f172a;border-color:rgba(255,255,255,.14);text-shadow:0 1px 2px rgba(0,0,0,.45)}' +
      '.ph{inset:-6%;filter:none}' +
      '.wash{background:linear-gradient(to bottom,rgba(0,0,0,.55),rgba(0,0,0,.28) 45%,rgba(0,0,0,.65))}' +
      '.badge .wash{background:rgba(0,0,0,.5)}' +
      '.fx{display:block}' +
      // The day cells become glass chips over the water, like the hub's.
      '.day{background:rgba(0,0,0,.35);border-color:rgba(255,255,255,.15);' +
      '-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}' +
      '.ttl,.dow,.meta{color:rgba(255,255,255,.8)}' +
      '.name,.wave,.b-temp,.b-name,.b-wave{color:#fff}' +
      '.wave small,.b-wave small,.foot{color:rgba(255,255,255,.72)}' +
      '.temp{background:rgba(0,0,0,.35);color:#fff;-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}' +
      '.b-dot{color:rgba(255,255,255,.5)}'
    )
  }

  /** Pause the motion while the card is off screen. */
  function watchVisibility(host) {
    if (typeof IntersectionObserver !== 'function') return
    new IntersectionObserver(function (entries) {
      var e = entries[entries.length - 1]
      if (e.isIntersecting) host.removeAttribute('data-goh-off')
      else host.setAttribute('data-goh-off', '')
    }).observe(host)
  }

  // ---- DOM helpers ---------------------------------------------------------

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    })
  }

  function brandFromOrigin() {
    try {
      var host = new URL(ORIGIN).hostname.replace(/^www\./, '')
      var base = host.split('.')[0] // "surfinghubs"
      return base.charAt(0).toUpperCase() + base.slice(1)
    } catch (e) {
      return 'Great Outdoor Hubs'
    }
  }

  /**
   * Dark-mode overrides, appended AFTER the light rules rather than replacing
   * them — same contract, same reasoning, as the conditions and river widgets:
   * an additive block can only affect a partner who opted in, where a
   * custom-property rewrite would put every existing light embed at risk.
   */
  function darkRules(accent) {
    return (
      '.card,.msg,.badge,.msg-sm{background:#18181b;border-color:#323238}' +
      // ⛔ `.badge` too, not just `.card`. The compact variant's name and lead
      // number carry no colour of their own — they inherit from `.badge`, which
      // is `#0f172a`. Overriding only `.card` left them dark-on-dark, i.e.
      // invisible, in the one variant most likely to sit in a page's sidebar.
      '.card,.badge{color:#e5e7eb}' +
      '.msg,.msg-sm{color:#94a3b8}' +
      '.ttl,.dow,.meta{color:#94a3b8}' +
      '.name,.wave,.b-temp{color:#f1f5f9}' +
      '.wave small,.b-wave small,.foot{color:#7c8ca4}' +
      '.day{border-color:#323238;background:#202024}' +
      '.b-dot{color:#475569}' +
      // The water-temp chip is `accent` at 8% alpha on white; on a dark card
      // that reads as a smudge, so it becomes a lightened tint of the same hue.
      '.temp{background:#27272a;color:#5eead4}' +
      '.temp{background:color-mix(in srgb,' + accent + ' 22%,#18181b);' +
      'color:color-mix(in srgb,' + accent + ',#ffffff 55%)}' +
      // Flat fallback first, lightened brand second — `color-mix` only reached
      // Baseline in 2023 and this runs on other people's sites.
      '.foot a,.b-link,.lnk{color:#5eead4}' +
      '.foot a,.b-link,.lnk{color:color-mix(in srgb,' + accent + ',#ffffff 55%)}' +
      darkSceneRules()
    )
  }

  /** `data-theme`, narrowed to the three values the sheet understands. */
  function readTheme(el) {
    var t = (el.getAttribute('data-theme') || '').trim().toLowerCase()
    return t === 'dark' || t === 'auto' ? t : 'light'
  }

  /**
   * `theme` is `dark` (always), `auto` (follow the visitor's OS preference) or
   * anything else (light, the default).
   *
   * ⛔ Light is the default and `auto` is opt-in. `prefers-color-scheme` inside
   * an embed reports the visitor's OPERATING SYSTEM, not the page the widget
   * sits on, so defaulting to auto would drop a dark card into a light website
   * for every visitor running dark mode. Only the partner knows which theirs is.
   */
  function styles(accent, theme) {
    var light = lightStyles(accent) + sceneStyles()
    // Last, so it beats the dark card's `.fx{display:block}` too.
    var still = '@media (prefers-reduced-motion:reduce){.scn *{animation:none!important}.fx{display:none!important}}'
    if (theme === 'dark') return light + darkRules(accent) + still
    if (theme === 'auto') return light + '@media (prefers-color-scheme:dark){' + darkRules(accent) + '}' + still
    return light + still
  }

  function lightStyles(accent) {
    return (
      ':host{all:initial}' +
      '*{box-sizing:border-box}' +
      '.card{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a;' +
      'background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:16px 18px;max-width:760px}' +
      '.head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px}' +
      '.ttl{font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:#64748b;margin:0}' +
      '.name{font-size:13px;font-weight:600;color:#0f172a}' +
      '.temp{display:inline-flex;align-items:center;gap:6px;background:' + accent + '14;color:' + accent + ';' +
      'font-size:13px;font-weight:600;padding:4px 12px;border-radius:999px}' +
      '.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(84px,1fr));gap:8px}' +
      '.day{display:flex;flex-direction:column;align-items:center;text-align:center;gap:3px;' +
      'border:1px solid #eef2f6;border-radius:12px;padding:10px 6px}' +
      '.dow{font-size:11px;font-weight:600;letter-spacing:.03em;text-transform:uppercase;color:#64748b}' +
      '.wave{font-size:18px;font-weight:700;color:#0f172a;line-height:1}' +
      '.wave small{font-size:11px;font-weight:400;color:#94a3b8}' +
      '.meta{font-size:11px;color:#64748b}' +
      '.foot{margin-top:12px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px;' +
      'font-size:11px;color:#94a3b8}' +
      '.foot a{color:' + accent + ';font-weight:600;text-decoration:none}' +
      '.foot a:hover{text-decoration:underline}' +
      '.msg{font-family:system-ui,sans-serif;font-size:13px;color:#64748b;padding:18px;' +
      'border:1px solid #e2e8f0;border-radius:16px;background:#fff}' +
      // Compact "now" badge (data-variant="now")
      '.badge{display:inline-flex;flex-wrap:wrap;align-items:center;gap:8px;' +
      'font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a;' +
      'background:#fff;border:1px solid #e2e8f0;border-radius:999px;padding:8px 14px;' +
      'font-size:14px;line-height:1.2;max-width:100%}' +
      '.b-name{font-weight:600}' +
      '.b-wave{font-weight:700}' +
      '.b-wave small{font-weight:400;color:#94a3b8;font-size:12px}' +
      '.b-temp{color:#0f172a}' +
      '.b-dot{color:#cbd5e1}' +
      '.b-link{color:' + accent + ';font-weight:600;text-decoration:none;font-size:12px}' +
      '.b-link:hover{text-decoration:underline}' +
      '.msg-sm{font-family:system-ui,sans-serif;font-size:13px;color:#64748b;' +
      'border:1px solid #e2e8f0;border-radius:999px;padding:8px 14px;background:#fff;' +
      'display:inline-block}' +
      // The fallback link. A CLASS, not an inline style, so `darkRules` can
      // lighten it — an inline colour wins over the override and would leave
      // the one link that still matters unreadable on the dark card.
      '.lnk{color:' + accent + ';font-weight:600;text-decoration:none}' +
      '.lnk:hover{text-decoration:underline}'
    )
  }

  function cardHtml(parsed, cfg, brand, link) {
    var cells = parsed.days
      .map(function (day) {
        var wave = day.waveFt != null ? Number(day.waveFt).toFixed(1) : '—'
        var period = day.periodS != null ? Math.round(day.periodS) + 's' : '—'
        var swell =
          day.swellDeg != null
            ? '<span class="meta">' + esc(degToCompass(day.swellDeg)) + '</span>'
            : ''
        return (
          '<div class="day">' +
          '<span class="dow">' + esc(shortWeekday(day.date)) + '</span>' +
          '<span class="wave">' + wave + ' <small>ft</small></span>' +
          '<span class="meta">' + period + '</span>' +
          swell +
          '</div>'
        )
      })
      .join('')

    var tempBadge =
      parsed.waterTempF != null
        ? '<span class="temp">Water ' + parsed.waterTempF + '°F</span>'
        : ''

    return (
      '<div class="card">' +
        sceneHtml(parsed, true, hubOrigin(link)) +
        '<div class="head">' +
          '<div><p class="ttl">7-day swell forecast</p>' +
          (cfg.name ? '<span class="name">' + esc(cfg.name) + '</span>' : '') +
          '</div>' +
          tempBadge +
        '</div>' +
        '<div class="grid">' + cells + '</div>' +
        '<div class="foot">' +
          '<span>Source: open-meteo Marine · always check local conditions.</span>' +
          '<a href="' + esc(link) + '" target="_blank" rel="noopener">Full forecast at ' + esc(brand) + ' →</a>' +
        '</div>' +
      '</div>'
    )
  }

  // Compact single-line "conditions now" badge. Uses open-meteo `current`,
  // falling back to today's daily reading if `current` is absent.
  function badgeHtml(parsed, cfg, brand, link) {
    var now = parsed.current || parsed.days[0] || {}
    var wave = now.waveFt != null ? Number(now.waveFt).toFixed(1) : '—'
    var period = now.periodS != null ? Math.round(now.periodS) + 's' : null
    var compass = now.swellDeg != null ? esc(degToCompass(now.swellDeg)) : null
    var swellBits = [period, compass].filter(Boolean).join(' ')

    return (
      '<div class="badge">' +
        sceneHtml(parsed, false, hubOrigin(link)) +
        (cfg.name ? '<span class="b-name">' + esc(cfg.name) + '</span>' : '') +
        '<span class="b-wave">' + wave + ' <small>ft</small>' + (swellBits ? ' @ ' + swellBits : '') + '</span>' +
        (parsed.waterTempF != null
          ? '<span class="b-dot">·</span><span class="b-temp">' + parsed.waterTempF + '°F</span>'
          : '') +
        '<span class="b-dot">·</span>' +
        '<a class="b-link" href="' + esc(link) + '" target="_blank" rel="noopener">' + esc(brand) + ' →</a>' +
      '</div>'
    )
  }

  function renderInto(host, cfg) {
    var root = host.shadowRoot || host.attachShadow({ mode: 'open' })
    var accent = cfg.accent || DEFAULT_ACCENT
    var brand = cfg.brand || brandFromOrigin()
    var link = cfg.href || ORIGIN
    var isBadge = cfg.variant === 'now'
    watchVisibility(host)

    function paint(inner) {
      root.innerHTML = '<style>' + styles(accent, cfg.theme) + '</style>' + inner
    }

    paint(
      isBadge
        ? '<div class="msg-sm">Loading conditions…</div>'
        : '<div class="msg">Loading the latest forecast…</div>'
    )

    fetch(buildMarineUrl(cfg.lat, cfg.lng))
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status)
        return r.json()
      })
      .then(function (json) {
        var parsed = parseMarine(json)
        if (!parsed.days.length && !parsed.current) throw new Error('empty')
        paint(isBadge ? badgeHtml(parsed, cfg, brand, link) : cardHtml(parsed, cfg, brand, link))
      })
      .catch(function () {
        paint(
          isBadge
            ? '<div class="msg-sm">Conditions unavailable · ' +
                '<a class="lnk" href="' + esc(link) + '" target="_blank" rel="noopener">' + esc(brand) + ' →</a></div>'
            : '<div class="msg">The live forecast is unavailable right now. ' +
                '<a class="lnk" href="' + esc(link) + '" target="_blank" rel="noopener">See it at ' + esc(brand) + ' →</a></div>'
        )
      })
  }

  function readConfig(el) {
    var lat = parseFloat(el.getAttribute('data-lat'))
    var lng = parseFloat(el.getAttribute('data-lng'))
    if (isNaN(lat) || isNaN(lng)) return null
    return {
      lat: lat,
      lng: lng,
      name: el.getAttribute('data-name') || '',
      href: el.getAttribute('data-href') || '',
      brand: el.getAttribute('data-brand') || '',
      accent: el.getAttribute('data-accent') || '',
      theme: readTheme(el),
      // 'now' → compact single-line badge; anything else → 7-day forecast card.
      variant: el.getAttribute('data-variant') === 'now' ? 'now' : 'forecast',
    }
  }

  function boot() {
    var els = document.querySelectorAll('.goh-surf-forecast')
    for (var i = 0; i < els.length; i++) {
      var el = els[i]
      if (el.getAttribute('data-goh-mounted') === '1') continue
      var cfg = readConfig(el)
      if (!cfg) continue
      el.setAttribute('data-goh-mounted', '1')
      renderInto(el, cfg)
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot)
  } else {
    boot()
  }
})()
