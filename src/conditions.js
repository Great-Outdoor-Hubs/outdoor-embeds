/*!
 * Great Outdoor Hubs — embeddable Go/No-Go conditions widget.
 *
 * Drop-in, dependency-free. A partner site pastes:
 *
 *   <div class="goh-conditions" data-site="<listing-id>" data-name="Ridgeline OHV Park"
 *        data-href="https://offroadhubs.com/operators/<listing-id>"></div>
 *   <a href="https://offroadhubs.com/operators/<listing-id>">Ridgeline OHV Park conditions · OffroadHubs</a>
 *   <script async src="https://offroadhubs.com/embed/conditions.js"></script>
 *
 * The raw <a> is the durable, crawlable backlink (present even if this script
 * never runs). This script upgrades the <div> into a live card rendered inside a
 * Shadow DOM (so it neither inherits nor pollutes host CSS).
 *
 * Three variants, one file, chosen by `data-variant`:
 *   • (default)  the Go/No-Go score card: score, verdict, top two drivers, week strip
 *   • `forecast` the 7-day table: day, sky, chance of rain, high/low
 *   • `now`      a compact one-line badge: name, score, verdict
 *
 * Three themes, chosen by `data-theme`: light (default), `dark`, or `auto` to
 * follow the visitor's OS preference. See `styles()` for why light is the
 * default and auto is never assumed.
 *
 * ⚠️ THIS is the canonical source. It is copied VERBATIM to each adopting hub's
 * public/embed/conditions.js by scripts/build-embed-widget.mjs, AND to the public
 * open-source mirror (outdoor-embeds) by scripts/sync-embed-oss.mjs. Edit HERE,
 * then run `pnpm build:embed` AND `pnpm sync:embed-oss` — never hand-edit either
 * set of generated copies. The public mirror is running on other people's sites,
 * so letting it drift is worse than never having published it.
 *
 * ⛔ UNLIKE the river and surf widgets, this one calls OUR backend
 * (`/api/conditions/:siteId` on the hub it was served from) rather than a public
 * third-party API. It has to: the score is computed from five pre-warmed caches
 * by a per-vertical axis registry, and neither can run in a partner's page. That
 * endpoint is CDN-cached per listing, so a thousand partner pages carrying the
 * same listing collapse to one origin hit per revalidation window.
 *
 * ⛔ `available: false` is NOT an error — it means this listing's vertical has no
 * conditions axes, or its caches are too sparse to score honestly. Render the
 * plain backlink and stop. Retrying, or showing a zero, would both be lies.
 *
 * ⛔ …and `available` governs the SCORE ONLY. The forecast variant reads the
 * `forecast` block and must never gate on it: `forecast_cache` covers 9,141 of
 * 9,144 listings, far more than the five caches a score needs, so gating would
 * blank a perfectly good forecast on any listing whose other caches are sparse.
 *
 * ⚠️ The verdict bands (go ≥ 70, caution ≥ 40) are the embed's copy of
 * `verdictFor` in packages/conditions-score/src/engine.ts. They are duplicated
 * here only to COLOR the per-day strip, which the API returns pre-verdicted; if
 * the bands ever move, the server stays authoritative and this only affects the
 * dots. Same arrangement as the surf widget's copy of surf-math.ts.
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

  // Verdict palette. Deliberately semantic and fixed rather than brand-derived:
  // on a partner's page this is the whole message, and a red/amber/green read is
  // understood before any text is. Chosen to stay distinguishable for the most
  // common colour-vision deficiencies (the pill always carries its label too, so
  // colour is never the only channel).
  var VERDICT = {
    go: { label: 'Go', fg: '#065f46', bg: '#d1fae5', dot: '#10b981' },
    caution: { label: 'Caution', fg: '#854d0e', bg: '#fef3c7', dot: '#f59e0b' },
    'no-go': { label: 'No go', fg: '#991b1b', bg: '#fee2e2', dot: '#ef4444' },
  }

  function verdictOf(v) {
    return VERDICT[v] || VERDICT.caution
  }

  // ---- pure helpers --------------------------------------------------------

  /** `data-theme`, narrowed to the three values the sheet understands. */
  function readTheme(el) {
    var t = (el.getAttribute('data-theme') || '').trim().toLowerCase()
    return t === 'dark' || t === 'auto' ? t : 'light'
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    })
  }

  function brandFromOrigin() {
    try {
      var host = new URL(ORIGIN).hostname.replace(/^www\./, '')
      var base = host.split('.')[0]
      return base.charAt(0).toUpperCase() + base.slice(1)
    } catch (e) {
      return 'Great Outdoor Hubs'
    }
  }

  /**
   * WMO weather code → short label.
   *
   * ⚠️ The embed's copy of `weatherCodeVisual` in
   * packages/site-shell/src/lib/weather-codes.ts. Duplicated because the embed
   * ships zero deps and that module imports Lucide components; keep the BUCKETS
   * and the wording identical. Its own header states the rule this inherits: a
   * day that reads "Showers" in the app must not read "Rain" on the website,
   * and it must not read a third thing on a partner's website either.
   */
  function weatherLabel(code) {
    if (code == null || !isFinite(code)) return 'Mixed'
    if (code === 0) return 'Clear'
    if (code <= 2) return 'Partly cloudy'
    if (code === 3) return 'Cloudy'
    if (code <= 48) return 'Fog'
    if (code <= 57) return 'Drizzle'
    if (code <= 67) return 'Rain'
    if (code <= 77) return 'Snow'
    if (code <= 82) return 'Showers'
    if (code <= 86) return 'Snow showers'
    if (code >= 95) return 'Storms'
    return 'Mixed'
  }

  var DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
  var DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

  /**
   * "2026-08-12" → "Wed", or "Today" when the date really is today.
   *
   * ⛔ "Today" is checked against the date, NOT against `index === 0`. The feed's
   * day 0 is the LISTING's local date as of the last sync, so if a sync is
   * missed, or the reader is a timezone ahead of the listing, row 0 is
   * yesterday — and a card that labels yesterday's weather "Today" is worse than
   * one that just names the weekday. Falling back to the weekday is always true.
   */
  function dayName(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''))
    if (!m) return ''
    var y = Number(m[1]), mo = Number(m[2]) - 1, day = Number(m[3])
    var now = new Date()
    if (now.getFullYear() === y && now.getMonth() === mo && now.getDate() === day) return 'Today'
    return DAY_NAMES[new Date(y, mo, day).getDay()] || ''
  }

  function degrees(v) {
    return typeof v === 'number' && isFinite(v) ? Math.round(v) + '°' : '–'
  }

  /**
   * "2026-08-11" → its weekday letter.
   *
   * ⛔ Parsed field by field, never `new Date("2026-08-11")`. That form is
   * spec'd as UTC midnight, so every viewer west of Greenwich would see the
   * strip shifted one day earlier than the forecast it labels.
   */
  function dayLetter(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''))
    if (!m) return ''
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    return DAY_LETTERS[d.getDay()] || ''
  }

  /** "2026-08-12T05:45:08Z" → "5:45am", the partner's local time. */
  function timeLabel(iso) {
    if (!iso) return null
    var d = new Date(iso)
    if (isNaN(d.getTime())) return null
    var h = d.getHours()
    var mins = d.getMinutes()
    var suffix = h >= 12 ? 'pm' : 'am'
    var h12 = h % 12 === 0 ? 12 : h % 12
    return h12 + ':' + (mins < 10 ? '0' : '') + mins + suffix
  }

  // ---- markup --------------------------------------------------------------

  /**
   * Dark-mode overrides, appended AFTER the light rules rather than replacing
   * them.
   *
   * ⛔ Deliberately additive. The light sheet is the shipped, proven look on
   * ~every embed in the wild, so a theme that rewrites every colour into custom
   * properties would put all of those at risk to serve the minority that asks
   * for dark. An override block can only affect a partner who opted in.
   *
   * ⚠️ The verdict pills keep their light chips (their colours are inline
   * styles, which win over any sheet). That is the right answer, not an
   * oversight: a pale green "Go" chip on a dark card still reads as a chip, and
   * the red/amber/green grammar is the widget's whole message.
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
      '.ttl,.lead-label,.row dt,.fc-sky{color:#94a3b8}' +
      '.name,.big,.row dd,.fc-day,.fc-temp{color:#f1f5f9}' +
      '.big small,.day-l,.foot,.fc-temp small{color:#7c8ca4}' +
      '.rows,.fc{border-top-color:#273449}' +
      '.fc-row{border-bottom-color:#1e293b}' +
      '.veto{background:#3f1d1d;color:#fca5a5}' +
      '.fc-pop{color:#60a5fa}' +
      '.b-dot{color:#475569}' +
      // Two declarations, not one. The hub accent is a 700-weight brand colour
      // chosen against white and goes muddy on a dark card, so it is lightened
      // — but `color-mix` only reached Baseline in 2023 and this runs on other
      // people's sites, so the flat teal above it is the fallback a browser
      // that drops the second line still gets.
      '.foot a,.b-link,.lnk{color:#5eead4}' +
      '.foot a,.b-link,.lnk{color:color-mix(in srgb,' + accent + ',#ffffff 55%)}'
    )
  }

  /**
   * `theme` is `dark` (always), `auto` (follow the visitor's OS preference) or
   * anything else (light, the default).
   *
   * ⛔ Light is the default and `auto` is opt-in, never the other way round.
   * `prefers-color-scheme` inside an embed reports the visitor's OPERATING
   * SYSTEM, not the page the widget is sitting on — so defaulting to auto would
   * drop a dark card into the middle of a light website for every visitor with
   * dark mode on. Only the partner knows which their page is.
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
      // ⚠️ A raw system stack, not the brand body face. This renders on someone
      // else's page inside `all:initial`, where our font variables do not exist
      // and loading a webfont would cost a partner's page weight for our brand.
      // The two sibling widgets make the same trade.
      '.card{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a;' +
      'background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:16px 18px;max-width:420px}' +
      '.head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:8px}' +
      '.ttl{font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:#64748b;margin:0}' +
      '.name{font-size:13px;font-weight:600;color:#0f172a}' +
      '.lead{display:flex;align-items:center;gap:14px;margin-top:12px}' +
      '.big{font-size:38px;font-weight:700;line-height:1;color:#0f172a;font-variant-numeric:tabular-nums}' +
      '.big small{font-size:14px;font-weight:400;color:#94a3b8;margin-left:2px}' +
      '.pill{display:inline-block;border-radius:999px;padding:4px 12px;font-size:13px;font-weight:700;line-height:1.3}' +
      '.lead-label{font-size:12px;color:#64748b;margin-top:5px}' +
      '.veto{margin-top:12px;border-radius:10px;background:#fee2e2;color:#991b1b;' +
      'padding:9px 12px;font-size:13px;font-weight:600}' +
      '.rows{margin:12px 0 0;padding:12px 0 0;border-top:1px solid #eef2f6;display:grid;gap:6px}' +
      '.row{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px}' +
      '.row dt{color:#64748b;margin:0}' +
      '.row dd{margin:0;font-weight:600;color:#0f172a;text-align:right}' +
      '.strip{margin-top:14px;display:flex;gap:6px}' +
      '.day{flex:1;text-align:center}' +
      '.day-dot{display:block;height:6px;border-radius:999px;margin-bottom:5px}' +
      '.day-l{font-size:11px;color:#94a3b8;font-weight:600}' +
      '.foot{margin-top:14px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px;' +
      'font-size:11px;color:#94a3b8}' +
      // 7-day forecast table (data-variant="forecast")
      '.fc{margin-top:12px;border-top:1px solid #eef2f6;padding-top:4px}' +
      '.fc-row{display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px solid #f4f7fa;font-size:13px}' +
      '.fc-row:last-child{border-bottom:0}' +
      '.fc-day{width:46px;flex:0 0 46px;font-weight:600;color:#0f172a}' +
      '.fc-sky{flex:1 1 auto;min-width:0;color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.fc-pop{flex:0 0 44px;text-align:right;color:#3b82f6;font-variant-numeric:tabular-nums;font-size:12px}' +
      '.fc-temp{flex:0 0 62px;text-align:right;font-variant-numeric:tabular-nums;color:#0f172a;font-weight:600}' +
      '.fc-temp small{font-weight:400;color:#94a3b8;margin-left:3px}' +
      '.foot a{color:' + accent + ';font-weight:600;text-decoration:none}' +
      '.foot a:hover{text-decoration:underline}' +
      '.msg{font-family:system-ui,sans-serif;font-size:13px;color:#64748b;padding:18px;' +
      'border:1px solid #e2e8f0;border-radius:16px;background:#fff;max-width:420px}' +
      // Compact "now" badge (data-variant="now")
      '.badge{display:inline-flex;flex-wrap:wrap;align-items:center;gap:8px;' +
      'font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a;' +
      'background:#fff;border:1px solid #e2e8f0;border-radius:999px;padding:8px 14px;' +
      'font-size:14px;line-height:1.2;max-width:100%}' +
      '.b-name{font-weight:600}' +
      '.b-score{font-weight:700;font-variant-numeric:tabular-nums}' +
      '.b-pill{border-radius:999px;padding:2px 9px;font-size:12px;font-weight:700}' +
      '.b-dot{color:#cbd5e1}' +
      '.b-link{color:' + accent + ';font-weight:600;text-decoration:none;font-size:12px}' +
      '.b-link:hover{text-decoration:underline}' +
      '.msg-sm{font-family:system-ui,sans-serif;font-size:13px;color:#64748b;' +
      'border:1px solid #e2e8f0;border-radius:999px;padding:8px 14px;background:#fff;' +
      'display:inline-block}' +
      // The fallback link. A CLASS, not an inline style, so `darkRules` can
      // lighten it — an inline colour would win over the override and leave the
      // one link that still matters unreadable on the dark card.
      '.lnk{color:' + accent + ';font-weight:600;text-decoration:none}' +
      '.lnk:hover{text-decoration:underline}'
    )
  }

  function stripHtml(daily) {
    if (!daily || daily.length < 2) return ''
    var cells = daily
      .slice(0, 7)
      .map(function (d) {
        var v = verdictOf(d.verdict)
        return (
          '<div class="day">' +
          '<span class="day-dot" style="background:' + v.dot + '"></span>' +
          '<span class="day-l">' + esc(dayLetter(d.date)) + '</span>' +
          '</div>'
        )
      })
      .join('')
    // The strip is decorative repetition of the numbers already read out above,
    // so it is hidden from assistive tech rather than spelling out seven dates.
    return '<div class="strip" aria-hidden="true">' + cells + '</div>'
  }

  /**
   * The partner's own `data-name` wins — they may brand the spot differently on
   * their site — but the server's name fills in when they omit it, so a
   * minimal embed still renders a labelled card instead of an anonymous score.
   */
  function displayName(data, cfg) {
    return cfg.name || (data && data.site && data.site.name) || ''
  }

  function cardHtml(data, cfg, brand, link, accent) {
    var v = verdictOf(data.verdict)
    var name = displayName(data, cfg)
    var drivers = (data.drivers || [])
      .map(function (d) {
        return (
          '<div class="row"><dt>' + esc(d.label) + '</dt>' +
          '<dd>' + esc(d.text) + '</dd></div>'
        )
      })
      .join('')
    var updated = timeLabel(data.updatedAt)

    return (
      '<div class="card">' +
        '<div class="head">' +
          '<p class="ttl">Conditions today</p>' +
          (name ? '<span class="name">' + esc(name) + '</span>' : '') +
        '</div>' +
        '<div class="lead">' +
          '<div>' +
            '<div class="big">' + esc(String(data.score)) + '<small>/100</small></div>' +
            '<div class="lead-label">Go/No-Go score</div>' +
          '</div>' +
          '<span class="pill" style="background:' + v.bg + ';color:' + v.fg + '">' + esc(v.label) + '</span>' +
        '</div>' +
        (data.vetoReason ? '<div class="veto">' + esc(data.vetoReason) + '</div>' : '') +
        (drivers ? '<dl class="rows">' + drivers + '</dl>' : '') +
        stripHtml(data.daily) +
        '<div class="foot">' +
          '<span>' + (updated ? 'Updated ' + esc(updated) + ' · ' : '') + 'check before you go.</span>' +
          '<a href="' + esc(link) + '" target="_blank" rel="noopener">Full forecast at ' + esc(brand) + ' →</a>' +
        '</div>' +
      '</div>'
    )
  }

  /**
   * The 7-day forecast card. Answers "what will it actually be like", where the
   * score card answers "should I go" — an operator will often want both, and a
   * visitor reads real temperatures faster than an abstract 0-100.
   *
   * Renders from `forecast` alone, so it works on a listing whose Go/No-Go score
   * is unavailable (the feed returns the two independently, on purpose).
   */
  function forecastHtml(data, cfg, brand, link) {
    var name = displayName(data, cfg)
    var days = (data.forecast && data.forecast.daily) || []
    var rows = days
      .map(function (d) {
        var pop = typeof d.precipProb === 'number' && d.precipProb >= 10
          ? esc(String(Math.round(d.precipProb))) + '%'
          : ''
        return (
          '<div class="fc-row">' +
            '<span class="fc-day">' + esc(dayName(d.date)) + '</span>' +
            '<span class="fc-sky">' + esc(weatherLabel(d.code)) + '</span>' +
            '<span class="fc-pop">' + pop + '</span>' +
            '<span class="fc-temp">' + esc(degrees(d.high)) +
              '<small>' + esc(degrees(d.low)) + '</small></span>' +
          '</div>'
        )
      })
      .join('')

    return (
      '<div class="card">' +
        '<div class="head">' +
          '<p class="ttl">7 day forecast</p>' +
          (name ? '<span class="name">' + esc(name) + '</span>' : '') +
        '</div>' +
        '<div class="fc">' + rows + '</div>' +
        '<div class="foot">' +
          '<span>High and low °F · check before you go.</span>' +
          '<a href="' + esc(link) + '" target="_blank" rel="noopener">More at ' + esc(brand) + ' →</a>' +
        '</div>' +
      '</div>'
    )
  }

  function badgeHtml(data, cfg, brand, link) {
    var v = verdictOf(data.verdict)
    var name = displayName(data, cfg)
    return (
      '<div class="badge">' +
        (name ? '<span class="b-name">' + esc(name) + '</span>' : '') +
        '<span class="b-score">' + esc(String(data.score)) + '</span>' +
        '<span class="b-pill" style="background:' + v.bg + ';color:' + v.fg + '">' + esc(v.label) + '</span>' +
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
    var isForecast = cfg.variant === 'forecast'

    function paint(inner) {
      root.innerHTML = '<style>' + styles(accent, cfg.theme) + '</style>' + inner
    }

    /**
     * One fallback for both "we could not reach the score" and "this listing has
     * no score to give". The partner's visitor does not care which, and both
     * resolve the same way: send them to the page that always has the full
     * picture. The backlink survives either way.
     */
    function fallback(message) {
      paint(
        isBadge
          ? '<div class="msg-sm">' + esc(message) + ' · ' +
              '<a class="lnk" href="' + esc(link) + '" target="_blank" rel="noopener">' + esc(brand) + ' →</a></div>'
          : '<div class="msg">' + esc(message) + ' ' +
              '<a class="lnk" href="' + esc(link) + '" target="_blank" rel="noopener">See the full forecast at ' + esc(brand) + ' →</a></div>'
      )
    }

    paint(
      isBadge
        ? '<div class="msg-sm">Loading conditions…</div>'
        : isForecast
          ? '<div class="msg">Loading the forecast…</div>'
          : '<div class="msg">Loading today’s conditions…</div>'
    )

    fetch(ORIGIN + '/api/conditions/' + encodeURIComponent(cfg.site))
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status)
        return r.json()
      })
      .then(function (data) {
        // ⛔ The two variants need DIFFERENT data and must be checked
        // separately. The forecast reads `forecast` and ignores `available`,
        // which describes the score; requiring a score here would blank a
        // perfectly good forecast on any listing whose other caches are sparse.
        if (isForecast) {
          if (!data || !data.forecast || !(data.forecast.daily || []).length) {
            fallback('The forecast for this spot is on its page.')
            return
          }
          paint(forecastHtml(data, cfg, brand, link))
          return
        }
        if (!data || !data.available || typeof data.score !== 'number') {
          fallback('Live conditions for this spot are on its page.')
          return
        }
        paint(
          isBadge
            ? badgeHtml(data, cfg, brand, link)
            : cardHtml(data, cfg, brand, link, accent)
        )
      })
      .catch(function () {
        fallback(
          isBadge
            ? 'Conditions unavailable'
            : isForecast
              ? 'The forecast is unavailable right now.'
              : 'The live conditions score is unavailable right now.'
        )
      })
  }

  function readConfig(el) {
    var site = (el.getAttribute('data-site') || '').trim()
    // Listing ids are slugs (`alaska-atv-adventures-ak`). Validated here so a
    // malformed embed fails locally instead of issuing a doomed request, and so
    // nothing from the host page can steer the URL we build.
    if (!/^[a-z0-9][a-z0-9-]{0,127}$/i.test(site)) return null
    return {
      site: site,
      name: el.getAttribute('data-name') || '',
      href: el.getAttribute('data-href') || '',
      brand: el.getAttribute('data-brand') || '',
      accent: el.getAttribute('data-accent') || '',
      theme: readTheme(el),
      // 'now' → compact single-line badge; 'forecast' → the 7-day table;
      // anything else → the score card.
      variant:
        el.getAttribute('data-variant') === 'now'
          ? 'now'
          : el.getAttribute('data-variant') === 'forecast'
            ? 'forecast'
            : 'score',
    }
  }

  function boot() {
    var els = document.querySelectorAll('.goh-conditions')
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
