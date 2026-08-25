/*!
 * Great Outdoor Hubs — embeddable river gauge widget.
 *
 * Drop-in, dependency-free. A partner site pastes:
 *
 *   <div class="goh-river-gauge" data-name="Lamoille River" data-site="04292201"
 *        data-href="https://paddlinghubs.com/rivers/<id>"></div>
 *   <a href="https://paddlinghubs.com/rivers/<id>">Lamoille River flow · PaddlingHubs</a>
 *   <script async src="https://paddlinghubs.com/embed/river.js"></script>
 *
 * The raw <a> is the durable, crawlable backlink (present even if this script
 * never runs). This script upgrades the <div> into a live flow card rendered
 * inside a Shadow DOM (so it neither inherits nor pollutes host CSS), fetching
 * the free, keyless, CORS-enabled USGS Water Services API directly from the
 * browser — no backend of ours is touched.
 *
 * Three themes, chosen by `data-theme`: light (default), `dark`, or `auto` to
 * follow the visitor's OS preference. See `styles()` for why light is the
 * default and auto is never assumed.
 *
 * ⚠️ THIS is the canonical source. It is copied VERBATIM to each adopting hub's
 * public/embed/river.js by scripts/build-embed-widget.mjs, AND to the public
 * open-source mirror (outdoor-embeds) by scripts/sync-embed-oss.mjs. Edit HERE,
 * then run `pnpm build:embed` AND `pnpm sync:embed-oss` — never hand-edit either
 * set of generated copies. The public mirror is running on other people's sites,
 * so letting it drift is worse than never having published it.
 *
 * ⚠️ The unit/format vocabulary is the embed's copy of
 * packages/ui/src/lib/water-parameters.ts (`waterReadingParts`). It is
 * intentionally DUPLICATED here (the embed must ship zero deps); keep the two in
 * sync if a unit or rounding rule ever changes. Same arrangement as the surf
 * widget's copy of surf-math.ts.
 *
 * ⛔ TWO endpoints, and only the first is required:
 *   • `iv`  (instantaneous)  → the current reading. Small (~7KB) and the whole
 *     point of the widget, so a failure here renders the fallback link.
 *   • `dv`  (daily values)   → 7 daily means for the sparkline. OPTIONAL — it
 *     503s transiently, and a sparkline is not worth taking the card down for,
 *     so its failure is swallowed and the card renders without it.
 * ⛔ Do NOT fetch `iv` with `period=P7D` to get both from one call: that is
 *     ~2,000 points and 161KB on a normal gauge, on someone else's page.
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
  var DEFAULT_ACCENT = '#0e7490' // river teal

  var IV = 'https://waterservices.usgs.gov/nwis/iv/'
  var DV = 'https://waterservices.usgs.gov/nwis/dv/'

  /** NWIS parameter codes we display, in lead-first order. */
  var DISCHARGE = '00060'
  var STAGE = '00065'
  var TEMP = '00010'

  // ---- pure helpers (ported from water-parameters.ts) ----------------------

  function round(v, places) {
    return String(Number(v.toFixed(places)))
  }

  function withThousands(n) {
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  }

  /**
   * A reading split into number + display unit, in US customary units — the
   * same split `waterReadingParts` does, and for the same reason: a range label
   * can print one unit across two numbers.
   */
  function readingParts(code, value) {
    if (typeof value !== 'number' || isNaN(value)) return null
    if (code === DISCHARGE) {
      return {
        value: Math.abs(value) < 10 ? round(value, 1) : withThousands(Math.round(value)),
        unit: 'cfs',
      }
    }
    if (code === STAGE) return { value: round(value, 2), unit: 'ft' }
    // NWIS 00010 is °C.
    if (code === TEMP) return { value: String(Math.round((value * 9) / 5 + 32)), unit: '°F' }
    return null
  }

  var LABELS = {}
  LABELS[DISCHARGE] = 'Streamflow'
  LABELS[STAGE] = 'Water level'
  LABELS[TEMP] = 'Water temp'

  /** Degrees hug the number; every other unit takes a space. */
  function joinParts(parts) {
    return parts.unit === '°F' ? parts.value + parts.unit : parts.value + ' ' + parts.unit
  }

  function ivUrl(site) {
    return (
      IV +
      '?format=json&sites=' +
      encodeURIComponent(site) +
      '&parameterCd=' +
      [DISCHARGE, STAGE, TEMP].join(',') +
      '&siteStatus=all'
    )
  }

  function dvUrl(site) {
    return (
      DV +
      '?format=json&sites=' +
      encodeURIComponent(site) +
      '&parameterCd=' +
      DISCHARGE +
      '&statCd=00003&period=P7D'
    )
  }

  /** NWIS wraps everything in value.timeSeries[]; -999999 is its "no data". */
  function seriesOf(json) {
    return (json && json.value && json.value.timeSeries) || []
  }

  function codeOf(ts) {
    try {
      return ts.variable.variableCode[0].value
    } catch (e) {
      return null
    }
  }

  function pointsOf(ts) {
    try {
      return ts.values[0].value || []
    } catch (e) {
      return []
    }
  }

  function numOrNull(raw) {
    var v = parseFloat(raw)
    // NWIS reports missing as -999999; a real gauge never reads that.
    return isNaN(v) || v <= -999999 ? null : v
  }

  function parseCurrent(json) {
    var out = { readings: [], stationName: null }
    var series = seriesOf(json)
    // ⛔ A site can expose the SAME parameter from several sensors (distinct
    // ts_id, e.g. two stage sensors on one structure). Take the first and drop
    // the rest — otherwise a partner's page renders "Water level" twice with
    // two different numbers and no way to tell which is the river.
    var seen = {}
    for (var i = 0; i < series.length; i++) {
      var code = codeOf(series[i])
      if (!code || !LABELS[code] || seen[code]) continue
      var pts = pointsOf(series[i])
      if (!pts.length) continue
      var v = numOrNull(pts[pts.length - 1].value)
      if (v == null) continue
      var parts = readingParts(code, v)
      if (!parts) continue
      seen[code] = true
      out.readings.push({ code: code, label: LABELS[code], parts: parts })
      if (!out.stationName) {
        try {
          out.stationName = series[i].sourceInfo.siteName || null
        } catch (e) {
          /* name is decoration; a gauge without one still reports numbers */
        }
      }
    }
    // Streamflow leads when present — it is the runnable/fishable number.
    out.readings.sort(function (a, b) {
      var order = [DISCHARGE, STAGE, TEMP]
      return order.indexOf(a.code) - order.indexOf(b.code)
    })
    return out
  }

  function parseDaily(json) {
    var series = seriesOf(json)
    for (var i = 0; i < series.length; i++) {
      if (codeOf(series[i]) !== DISCHARGE) continue
      var pts = pointsOf(series[i])
      var vals = []
      for (var j = 0; j < pts.length; j++) {
        var v = numOrNull(pts[j].value)
        if (v != null) vals.push(v)
      }
      if (vals.length >= 2) return vals
    }
    return null
  }

  // ---- DOM helpers ---------------------------------------------------------

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    })
  }

  /** `data-theme`, narrowed to the three values the sheet understands. */
  function readTheme(el) {
    var t = (el.getAttribute('data-theme') || '').trim().toLowerCase()
    return t === 'dark' || t === 'auto' ? t : 'light'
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
   * 7-day streamflow trend as an inline SVG polyline. Flat series get a mid-line
   * rather than a divide-by-zero, so a steady river renders steady instead of
   * blank.
   */
  function sparkline(vals, accent) {
    var W = 120
    var H = 28
    var min = Math.min.apply(null, vals)
    var max = Math.max.apply(null, vals)
    var span = max - min
    var pts = vals
      .map(function (v, i) {
        var x = vals.length === 1 ? W / 2 : (i / (vals.length - 1)) * W
        var y = span === 0 ? H / 2 : H - ((v - min) / span) * H
        return x.toFixed(1) + ',' + y.toFixed(1)
      })
      .join(' ')
    return (
      '<svg class="spark" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" ' +
      'aria-hidden="true" preserveAspectRatio="none">' +
      '<polyline points="' + pts + '" fill="none" stroke="' + accent + '" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round"/></svg>'
    )
  }

  /**
   * Dark-mode overrides, appended AFTER the light rules rather than replacing
   * them — same contract, same reasoning, as the conditions widget: an additive
   * block can only affect a partner who opted in, where a custom-property
   * rewrite would put every existing light embed at risk.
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
      '.ttl,.lead-label,.row dt{color:#94a3b8}' +
      '.name,.big,.row dd{color:#f1f5f9}' +
      '.big small,.b-val small,.foot{color:#7c8ca4}' +
      '.rows{border-top-color:#273449}' +
      '.b-dot{color:#475569}' +
      // Flat fallback first, lightened brand second — `color-mix` only reached
      // Baseline in 2023 and this runs on other people's sites.
      '.foot a,.b-link,.lnk{color:#5eead4}' +
      '.foot a,.b-link,.lnk{color:color-mix(in srgb,' + accent + ',#ffffff 55%)}' +
      // The sparkline's stroke is a presentation ATTRIBUTE, which any CSS rule
      // outranks — so the trend line lightens with everything else rather than
      // sinking into the dark card.
      '.spark polyline{stroke:#5eead4}' +
      '.spark polyline{stroke:color-mix(in srgb,' + accent + ',#ffffff 55%)}'
    )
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
      'background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:16px 18px;max-width:420px}' +
      '.head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:8px}' +
      '.ttl{font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:#64748b;margin:0}' +
      '.name{font-size:13px;font-weight:600;color:#0f172a}' +
      '.lead{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;margin-top:10px}' +
      '.big{font-size:30px;font-weight:700;line-height:1;color:#0f172a;font-variant-numeric:tabular-nums}' +
      '.big small{font-size:13px;font-weight:400;color:#94a3b8;margin-left:4px}' +
      '.lead-label{font-size:12px;color:#64748b;margin-top:4px}' +
      '.spark{display:block}' +
      '.rows{margin:12px 0 0;padding:12px 0 0;border-top:1px solid #eef2f6;display:grid;gap:6px}' +
      '.row{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px}' +
      '.row dt{color:#64748b;margin:0}' +
      '.row dd{margin:0;font-weight:600;font-variant-numeric:tabular-nums;color:#0f172a}' +
      '.foot{margin-top:12px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px;' +
      'font-size:11px;color:#94a3b8}' +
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
      '.b-val{font-weight:700;font-variant-numeric:tabular-nums}' +
      '.b-val small{font-weight:400;color:#94a3b8;font-size:12px}' +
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

  function cardHtml(cur, daily, cfg, brand, link, accent) {
    var lead = cur.readings[0]
    var rest = cur.readings.slice(1)
    var rows = rest
      .map(function (r) {
        return (
          '<div class="row"><dt>' + esc(r.label) + '</dt>' +
          '<dd>' + esc(joinParts(r.parts)) + '</dd></div>'
        )
      })
      .join('')

    return (
      '<div class="card">' +
        '<div class="head">' +
          '<p class="ttl">Flowing now</p>' +
          (cfg.name ? '<span class="name">' + esc(cfg.name) + '</span>' : '') +
        '</div>' +
        '<div class="lead">' +
          '<div>' +
            '<div class="big">' + esc(lead.parts.value) + '<small>' + esc(lead.parts.unit) + '</small></div>' +
            '<div class="lead-label">' + esc(lead.label) + '</div>' +
          '</div>' +
          (daily ? sparkline(daily, accent) : '') +
        '</div>' +
        (rows ? '<dl class="rows">' + rows + '</dl>' : '') +
        '<div class="foot">' +
          '<span>USGS' + (cfg.site ? ' ' + esc(cfg.site) : '') + ' · check conditions before you go.</span>' +
          '<a href="' + esc(link) + '" target="_blank" rel="noopener">Full river page at ' + esc(brand) + ' →</a>' +
        '</div>' +
      '</div>'
    )
  }

  function badgeHtml(cur, cfg, brand, link) {
    var lead = cur.readings[0]
    return (
      '<div class="badge">' +
        (cfg.name ? '<span class="b-name">' + esc(cfg.name) + '</span>' : '') +
        '<span class="b-val">' + esc(lead.parts.value) + ' <small>' + esc(lead.parts.unit) + '</small></span>' +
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

    function fail() {
      paint(
        isBadge
          ? '<div class="msg-sm">Flow unavailable · ' +
              '<a class="lnk" href="' + esc(link) + '" target="_blank" rel="noopener">' + esc(brand) + ' →</a></div>'
          : '<div class="msg">The live gauge reading is unavailable right now. ' +
              '<a class="lnk" href="' + esc(link) + '" target="_blank" rel="noopener">See it at ' + esc(brand) + ' →</a></div>'
      )
    }

    paint(
      isBadge
        ? '<div class="msg-sm">Loading flow…</div>'
        : '<div class="msg">Loading the latest gauge reading…</div>'
    )

    function getJson(url) {
      return fetch(url).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status)
        return r.json()
      })
    }

    // The badge needs one call; the card wants a sparkline it can live without.
    var currentP = getJson(ivUrl(cfg.site))
    var dailyP = isBadge
      ? Promise.resolve(null)
      : getJson(dvUrl(cfg.site)).then(parseDaily, function () {
          // ⛔ Swallowed on purpose: `dv` 503s transiently and the sparkline is
          // decoration. Taking the whole card down for it would make the widget
          // look broken on a partner's page for a decorative failure.
          return null
        })

    Promise.all([currentP, dailyP])
      .then(function (both) {
        var cur = parseCurrent(both[0])
        if (!cur.readings.length) throw new Error('empty')
        paint(
          isBadge
            ? badgeHtml(cur, cfg, brand, link)
            : cardHtml(cur, both[1], cfg, brand, link, accent)
        )
      })
      .catch(fail)
  }

  function readConfig(el) {
    // ⛔ Read as a STRING, never parseInt — NWIS station ids are zero-padded
    // ("04292201"), and a numeric round-trip silently drops the leading zero and
    // queries a different gauge.
    var site = (el.getAttribute('data-site') || '').trim()
    if (!/^\d{8,15}$/.test(site)) return null
    return {
      site: site,
      name: el.getAttribute('data-name') || '',
      href: el.getAttribute('data-href') || '',
      brand: el.getAttribute('data-brand') || '',
      accent: el.getAttribute('data-accent') || '',
      theme: readTheme(el),
      // 'now' → compact single-line badge; anything else → the flow card.
      variant: el.getAttribute('data-variant') === 'now' ? 'now' : 'flow',
    }
  }

  function boot() {
    var els = document.querySelectorAll('.goh-river-gauge')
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
