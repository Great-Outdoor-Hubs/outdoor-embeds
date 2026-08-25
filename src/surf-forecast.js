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
  var DEFAULT_ACCENT = '#0369a1' // surf blue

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
      '.card,.msg,.badge,.msg-sm{background:#111827;border-color:#273449}' +
      // ⛔ `.badge` too, not just `.card`. The compact variant's name and lead
      // number carry no colour of their own — they inherit from `.badge`, which
      // is `#0f172a`. Overriding only `.card` left them dark-on-dark, i.e.
      // invisible, in the one variant most likely to sit in a page's sidebar.
      '.card,.badge{color:#e5e7eb}' +
      '.msg,.msg-sm{color:#94a3b8}' +
      '.ttl,.dow,.meta{color:#94a3b8}' +
      '.name,.wave,.b-temp{color:#f1f5f9}' +
      '.wave small,.b-wave small,.foot{color:#7c8ca4}' +
      '.day{border-color:#243244;background:#151f31}' +
      '.b-dot{color:#475569}' +
      // The water-temp chip is `accent` at 8% alpha on white; on a dark card
      // that reads as a smudge, so it becomes a lightened tint of the same hue.
      '.temp{background:#1e3a3a;color:#5eead4}' +
      '.temp{background:color-mix(in srgb,' + accent + ' 22%,#111827);' +
      'color:color-mix(in srgb,' + accent + ',#ffffff 55%)}' +
      // Flat fallback first, lightened brand second — `color-mix` only reached
      // Baseline in 2023 and this runs on other people's sites.
      '.foot a,.b-link,.lnk{color:#5eead4}' +
      '.foot a,.b-link,.lnk{color:color-mix(in srgb,' + accent + ',#ffffff 55%)}'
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
    var light = lightStyles(accent)
    if (theme === 'dark') return light + darkRules(accent)
    if (theme === 'auto') return light + '@media (prefers-color-scheme:dark){' + darkRules(accent) + '}'
    return light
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
