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
 *
 * ⛔ A THIRD call, also optional: `/api/river-flood/:gauge` on our own hub, for
 * the National Weather Service flood status (October 2026). NWS categories live
 * in our nwps_gauges table, matched to USGS gauges with a datum check, so this
 * one has to be served. The feed sends finished sentences built by
 * packages/ui/src/lib/water-status.ts (the same helpers NwsGaugeNotice renders
 * on river pages); this file does no flood logic and must not start. Its
 * failure, or `nws: null`, renders the card exactly as before: no NWS line is
 * never "no flood risk", so nothing is printed in its place. ⛔ The card never
 * waits for it: it paints on the USGS answer and repaints when NWS arrives.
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
   * Which hub serves the flood feed and the river photos. The script's own
   * origin when that is one of our hubs (or a local preview); otherwise the hub
   * `data-href` points at, which is how a copy served from the open-source
   * mirror on a CDN still finds them. Null when neither is ours: no flood line,
   * no photo, and no doomed request.
   *
   * ⛔ Never `ORIGIN + '/embed/img/'` for the photo: on jsDelivr or a
   * self-hosted copy that is a 404 on every render.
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
      out.readings.push({ code: code, label: LABELS[code], parts: parts, value: v })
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
      '.card,.msg,.badge,.msg-sm{background:#18181b;border-color:#323238}' +
      // ⛔ `.badge` too, not just `.card`. The compact variant's name and lead
      // number carry no colour of their own — they inherit from `.badge`, which
      // is `#0f172a`. Overriding only `.card` left them dark-on-dark, i.e.
      // invisible, in the one variant most likely to sit in a page's sidebar.
      '.card,.badge{color:#e5e7eb}' +
      '.msg,.msg-sm{color:#94a3b8}' +
      '.ttl,.lead-label,.row dt{color:#94a3b8}' +
      '.name,.big,.row dd{color:#f1f5f9}' +
      '.big small,.b-val small,.foot{color:#7c8ca4}' +
      '.rows{border-top-color:#323238}' +
      '.b-dot{color:#475569}' +
      // Flat fallback first, lightened brand second — `color-mix` only reached
      // Baseline in 2023 and this runs on other people's sites.
      '.foot a,.b-link,.lnk{color:#5eead4}' +
      '.foot a,.b-link,.lnk{color:color-mix(in srgb,' + accent + ',#ffffff 55%)}' +
      // The sparkline's stroke is a presentation ATTRIBUTE, which any CSS rule
      // outranks — so the trend line lightens with everything else rather than
      // sinking into the dark card.
      '.spark polyline{stroke:#5eead4}' +
      '.spark polyline{stroke:color-mix(in srgb,' + accent + ',#ffffff 55%)}' +
      // NWS category colours: the light values fall to 2.5-3:1 on a dark card,
      // so text switches to each category's dark value (water-status.ts).
      '.nws-chip,.b-flood{color:var(--nws-d)}' +
      '.nws{border-color:color-mix(in srgb,var(--nws-d) 40%,transparent);' +
      'background:color-mix(in srgb,var(--nws-d) 10%,transparent)}' +
      '.nws p,.nws-calm{color:#cbd5e1}' +
      '.nws-src,.nws-credit{color:#94a3b8}' +
      darkSceneRules()
    )
  }

  // ---- the river behind the card -------------------------------------------

  /**
   * Which river photograph the reading shows: under the middle half of this
   * gauge's past readings for today, in it, or over it. ⚠️ The embed's copy of
   * `flowStateFor` (packages/site-shell/src/lib/right-now-cards.ts), on the
   * same three photos the hub's "Right now" river card draws. An NWS flood
   * category is always high. No normal range (or no discharge reading) means
   * no photo: a river is never pictured low or high on a guess.
   */
  function flowState(cfs, normal, nws) {
    var cat = nws && nws.category
    if (cat === 'minor' || cat === 'moderate' || cat === 'major') return 'high'
    if (!normal || typeof cfs !== 'number' || !isFinite(cfs)) return null
    if (cfs > normal.p75) return 'high'
    if (cfs < normal.p25) return 'low'
    return 'normal'
  }

  /** Where the water is in each photo (fraction of the height), from RightNowConditionCards' RIVER_WATER. */
  var WATER = { low: [52, 95], normal: [55, 82], high: [50, 92] }

  function noise(i, salt) {
    var x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453
    return x - Math.floor(x)
  }

  /** The current: a strip of soft streaks that wraps sideways. Port of RightNowPhotoCard's streakTile. */
  function streakTile(size, height, count, salt) {
    var body = ''
    for (var i = 0; i < count; i++) {
      var x = noise(i, salt) * size
      var y = (noise(i, salt + 1) * height).toFixed(1)
      var w = (30 + noise(i, salt + 2) * 60).toFixed(1)
      for (var k = 0; k < 2; k++) {
        body += '<rect x="' + (x - k * size).toFixed(1) + '" y="' + y + '" width="' + w + '" height="1.2" rx="0.6" fill="url(#g)"/>'
      }
    }
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + height + '"><defs><linearGradient id="g">' +
      '<stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.8"/>' +
      '<stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>' + body + '</svg>'
    return "url('data:image/svg+xml," + encodeURIComponent(svg) + "')"
  }
  var CURRENT = streakTile(360, 90, 9, 503)

  /**
   * The river photo with the hub card's current on it: streaks slide across
   * the water, faster the further above normal it runs, fainter in a trickle.
   * Decorative, so hidden from assistive tech.
   */
  function sceneHtml(state, ratio, withFx, img) {
    if (!img) return ''
    if (!state) return ''
    var band = WATER[state]
    var r = Math.min(4, Math.max(0.15, ratio || 1))
    var seconds = Math.min(6, Math.max(0.7, 3 / Math.pow(r, 0.7)))
    var alpha = state === 'high' ? 0.5 : state === 'normal' ? 0.35 : 0.22
    var fx = ''
    if (withFx) {
      var layers = [[1, 1], [0.6, 0.7]]
        .map(function (l) {
          var size = 360 * l[1]
          return '<div class="slide" style="background-image:' + CURRENT + ';background-size:' + size + 'px ' + (90 * l[1]) +
            'px;--t:' + size + 'px;animation-duration:' + (seconds / l[0]).toFixed(2) + 's;opacity:' + (alpha * l[1]).toFixed(2) + '"></div>'
        })
        .join('')
      fx = '<div class="fx"><div class="water" style="top:' + band[0] + '%;height:' + (band[1] - band[0]) + '%">' + layers + '</div></div>'
    }
    return (
      '<div class="scn" aria-hidden="true">' +
        '<div class="ph" style="background-image:url(\'' + img + '/embed/img/river-' + state + '.webp\')"></div>' +
        '<div class="wash"></div>' + fx +
      '</div>'
    )
  }

  /** The light card is frosted glass over the river; the dark card is the hub's photo tile. */
  function sceneStyles() {
    return (
      '.card,.badge{position:relative;overflow:hidden;isolation:isolate}' +
      // Light = frosted glass (founder, 2026-11-03: the faded photo band read
      // poorly; "a blur effect or glass effect"): the whole photo, blurred,
      // under a translucent white pane, so the dark text keeps a light ground.
      '.scn{position:absolute;inset:0;z-index:-1;pointer-events:none;overflow:hidden}' +
      '.ph{position:absolute;inset:-12%;background-size:cover;background-position:center;filter:blur(18px) saturate(1.2);' +
      'animation:goh-drift 48s ease-in-out infinite alternate;will-change:transform}' +
      '@keyframes goh-drift{from{transform:scale(1.02) translate3d(-1.5%,0,0)}to{transform:scale(1.02) translate3d(1.5%,0,0)}}' +
      '.wash{position:absolute;inset:0;background:rgba(255,255,255,.68)}' +
      // The light sheets' pale greys (#94a3b8) were picked for white; on glass
      // over a storm or a canyon they wash out, so secondary text darkens a step.
      '.foot,.credit,.date,.note,.legend,.mdetail,.out,.nws-credit,.day-l,.big small,.wave small,' +
      '.b-wave small,.b-val small,.fc-temp small,.when small,.quiet-note{color:#475569;opacity:1}' +
      '.ttl,.lead-label,.row dt,.fc-sky,.dow,.meta,.facts,.away,.detail,.band-l,.msg{color:#334155}' +
      '.fx{display:none;position:absolute;inset:0}' +
      '.water{position:absolute;left:0;right:0;overflow:hidden;' +
      '-webkit-mask-image:linear-gradient(transparent,#000 20%,#000 80%,transparent);' +
      'mask-image:linear-gradient(transparent,#000 20%,#000 80%,transparent)}' +
      '.slide{position:absolute;top:0;bottom:0;left:calc(var(--t) * -1);right:0;background-repeat:repeat;' +
      'animation:goh-slide 2s linear infinite;will-change:transform}' +
      '@keyframes goh-slide{from{transform:translate3d(0,0,0)}to{transform:translate3d(var(--t),0,0)}}' +
      // The normal-range bar under the lead: today's middle half, the median, the reading.
      '.band{position:relative;height:6px;border-radius:999px;background:#e2e8f0;margin-top:12px}' +
      '.band-n{position:absolute;top:0;bottom:0;border-radius:999px;background:#7dd3fc}' +
      '.band-m{position:absolute;top:-2px;bottom:-2px;width:2px;background:#64748b}' +
      '.band-v{position:absolute;top:50%;width:12px;height:12px;margin:-6px 0 0 -6px;border-radius:999px;' +
      'background:#0ea5e9;border:2px solid #fff;box-shadow:0 0 0 1px rgba(15,23,42,.15)}' +
      '.band-l{margin-top:6px;font-size:11px;color:#64748b;font-variant-numeric:tabular-nums}' +
      ':host([data-goh-off]) .scn *{animation-play-state:paused}'
    )
  }

  /** Photo rules for the dark card, appended inside `darkRules` so `auto` follows the OS with it. */
  function darkSceneRules() {
    return (
      '.card,.badge{background:#0f172a;border-color:rgba(255,255,255,.14);text-shadow:0 1px 2px rgba(0,0,0,.45)}' +
      '.ph{inset:-6%;filter:none}' +
      '.wash{background:linear-gradient(to bottom,rgba(0,0,0,.58),rgba(0,0,0,.3) 45%,rgba(0,0,0,.7))}' +
      '.badge .wash{background:rgba(0,0,0,.5)}' +
      '.fx{display:block}' +
      '.ttl,.lead-label,.row dt{color:rgba(255,255,255,.8)}' +
      '.name,.big,.row dd,.b-name,.b-val{color:#fff}' +
      '.big small,.b-val small,.foot,.band-l{color:rgba(255,255,255,.72)}' +
      '.rows{border-top-color:rgba(255,255,255,.18)}' +
      '.b-dot{color:rgba(255,255,255,.5)}' +
      '.band{background:rgba(255,255,255,.2)}.band-n{background:rgba(125,211,252,.55)}.band-m{background:rgba(255,255,255,.7)}' +
      '.nws{background:rgba(0,0,0,.4)}' +
      '.nws p,.nws-calm{color:rgba(255,255,255,.85)}.nws-src,.nws-credit{color:rgba(255,255,255,.65)}'
    )
  }

  /** Today's normal as a bar: where the reading sits against the middle half of past readings. */
  function bandHtml(cfs, normal) {
    if (!normal || typeof cfs !== 'number') return ''
    var max = Math.max(cfs, normal.p75) * 1.25
    var x = function (v) { return Math.min(100, (v / max) * 100).toFixed(1) + '%' }
    var fmt = function (n) { return n >= 100 ? withThousands(Math.round(n)) : String(Math.round(n * 10) / 10) }
    return (
      '<div class="band" role="img" aria-label="' + esc(fmt(cfs) + ' cfs; normal for today is ' + fmt(normal.p25) + ' to ' + fmt(normal.p75)) + '">' +
        '<span class="band-n" style="left:' + x(normal.p25) + ';width:calc(' + x(normal.p75) + ' - ' + x(normal.p25) + ')"></span>' +
        '<span class="band-m" style="left:' + x(normal.p50) + '"></span>' +
        '<span class="band-v" style="left:' + x(cfs) + '"></span>' +
      '</div>' +
      '<div class="band-l">Normal for today: ' + esc(fmt(normal.p25)) + ' to ' + esc(fmt(normal.p75)) + ' cfs</div>'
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
      '.lnk:hover{text-decoration:underline}' +
      // National Weather Service flood block. The category colour arrives as
      // --nws / --nws-d on the element; the label always rides beside it, so
      // colour is never the only channel.
      '.nws{margin-top:12px;border:1px solid #fed7aa;border-radius:12px;padding:10px 12px;' +
      'border-color:color-mix(in srgb,var(--nws) 40%,transparent);' +
      'background:color-mix(in srgb,var(--nws) 7%,transparent)}' +
      '.nws-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}' +
      '.nws-chip{font-size:13px;font-weight:700;color:var(--nws)}' +
      '.nws-src{font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:#64748b}' +
      '.nws p{margin:5px 0 0;font-size:12.5px;line-height:1.4;color:#334155}' +
      '.nws-calm{margin:10px 0 0;font-size:12px;line-height:1.45;color:#64748b}' +
      '.nws-calm b{font-weight:600}' +
      '.nws-credit{margin:8px 0 0;font-size:10.5px;color:#94a3b8}' +
      '.b-flood{font-size:12px;font-weight:700;color:var(--nws)}'
    )
  }

  /** The NWS colour pair as inline custom properties, validated as hex. */
  function nwsVars(n) {
    var hex = /^#[0-9a-f]{3,8}$/i
    var c = hex.test(n.color || '') ? n.color : '#9a3412'
    var d = hex.test(n.colorDark || '') ? n.colorDark : '#fb923c'
    return ' style="--nws:' + c + ';--nws-d:' + d + '"'
  }

  /**
   * The National Weather Service block for the card. Loud while NWS reports
   * action stage or worse; otherwise a quiet note under the readings. Every
   * line is NWS's own, labelled as such.
   */
  function nwsHtml(n) {
    if (!n) return { top: '', bottom: '' }
    if (n.category && n.label) {
      return {
        top:
          '<div class="nws"' + nwsVars(n) + ' role="status">' +
            '<div class="nws-head"><span class="nws-chip">⚠ ' + esc(n.label) + '</span>' +
            '<span class="nws-src">' + esc(n.source) + '</span></div>' +
            (n.stageLine ? '<p>' + esc(n.stageLine) + '</p>' : '') +
            (n.impact ? '<p>' + esc(n.impact) + '</p>' : '') +
            (n.forecast ? '<p>' + esc(n.forecast) + '</p>' : '') +
          '</div>',
        bottom: '<p class="nws-credit">' + esc(n.attribution) + '</p>',
      }
    }
    var lines = [n.belowFloodStage ? 'Below flood stage.' : '', n.stageLine || '', n.forecast || '']
      .filter(function (x) { return x })
      .map(esc)
      .join(' ')
    if (!lines) return { top: '', bottom: '' }
    return {
      top: '',
      bottom:
        '<p class="nws-calm"><b>' + esc(n.source) + ':</b> ' + lines + '</p>' +
        '<p class="nws-credit">' + esc(n.attribution) + '</p>',
    }
  }

  /** The discharge reading, when the gauge reports one: what the photo and the normal bar compare. */
  function dischargeOf(cur) {
    for (var i = 0; i < cur.readings.length; i++) if (cur.readings[i].code === DISCHARGE) return cur.readings[i].value
    return null
  }

  function cardHtml(cur, daily, cfg, brand, link, accent, nws, normal) {
    var lead = cur.readings[0]
    var cfs = dischargeOf(cur)
    var state = flowState(cfs, normal, nws)
    var flood = nwsHtml(nws)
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
        sceneHtml(state, normal && cfs != null ? cfs / normal.p50 : 1, true, hubOrigin(link)) +
        '<div class="head">' +
          '<p class="ttl">Flowing now</p>' +
          (cfg.name ? '<span class="name">' + esc(cfg.name) + '</span>' : '') +
        '</div>' +
        flood.top +
        '<div class="lead">' +
          '<div>' +
            '<div class="big">' + esc(lead.parts.value) + '<small>' + esc(lead.parts.unit) + '</small></div>' +
            '<div class="lead-label">' + esc(lead.label) + '</div>' +
          '</div>' +
          (daily ? sparkline(daily, accent) : '') +
        '</div>' +
        bandHtml(cfs, normal) +
        (rows ? '<dl class="rows">' + rows + '</dl>' : '') +
        flood.bottom +
        '<div class="foot">' +
          '<span>USGS' + (cfg.site ? ' ' + esc(cfg.site) : '') + ' · check conditions before you go.</span>' +
          '<a href="' + esc(link) + '" target="_blank" rel="noopener">Full river page at ' + esc(brand) + ' →</a>' +
        '</div>' +
      '</div>'
    )
  }

  function badgeHtml(cur, cfg, brand, link, nws, normal) {
    var lead = cur.readings[0]
    var state = flowState(dischargeOf(cur), normal, nws)
    // Only a flood category earns room on the one-line badge; a calm NWS note
    // does not, and its absence says nothing either way.
    var flood = nws && nws.category && nws.label
      ? '<span class="b-flood"' + nwsVars(nws) + ' title="' + esc(nws.source) + '">⚠ ' + esc(nws.label) + '</span>'
      : ''
    return (
      '<div class="badge">' +
        sceneHtml(state, 1, false, hubOrigin(link)) +
        (cfg.name ? '<span class="b-name">' + esc(cfg.name) + '</span>' : '') +
        '<span class="b-val">' + esc(lead.parts.value) + ' <small>' + esc(lead.parts.unit) + '</small></span>' +
        flood +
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

    // A Canadian station: nothing to fetch, so a plain link to the river page.
    if (cfg.linkOnly) {
      var label = 'See ' + esc(cfg.name || 'this river') + ' at ' + esc(brand) + ' →'
      paint(
        '<div class="' + (isBadge ? 'msg-sm' : 'msg') + '">' +
          '<a class="lnk" href="' + esc(link) + '" target="_blank" rel="noopener">' + label + '</a></div>'
      )
      return
    }

    watchVisibility(host)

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

    // Optional, like the sparkline, and NEVER awaited by the card: the card
    // paints the moment USGS answers, and the NWS block is added when (if) it
    // arrives. Any failure, or no NWS point, leaves the card as it was.
    var feed = hubOrigin(link)
    var floodP = !feed
      ? Promise.resolve(null)
      : getJson(feed + '/api/river-flood/' + encodeURIComponent(cfg.site)).then(
          // `normal` (today's percentiles) rides the same call: it picks the photo.
          function (j) { return j && (j.nws || j.normal) ? { nws: j.nws || null, normal: j.normal || null } : null },
          function () { return null }
        )

    Promise.all([currentP, dailyP])
      .then(function (both) {
        var cur = parseCurrent(both[0])
        if (!cur.readings.length) throw new Error('empty')
        var draw = function (extra) {
          var nws = extra && extra.nws
          var normal = extra && extra.normal
          paint(
            isBadge
              ? badgeHtml(cur, cfg, brand, link, nws, normal)
              : cardHtml(cur, both[1], cfg, brand, link, accent, nws, normal)
          )
        }
        draw(null)
        floodP.then(function (extra) { if (extra) draw(extra) })
      })
      .catch(fail)
  }

  function readConfig(el) {
    // ⛔ Read as a STRING, never parseInt — NWIS station ids are zero-padded
    // ("04292201"), and a numeric round-trip silently drops the leading zero and
    // queries a different gauge.
    var site = (el.getAttribute('data-site') || '').trim()
    // ⛔ A Water Survey of Canada station ("05MJ003") is not on USGS Water
    // Services. River pages offered snippets for Canadian reaches until
    // 2026-12-17, so a pasted one renders a link card instead of a blank box.
    // Mirrors `isWscStationId` in packages/site-shell/src/lib/gauge-name.ts.
    var canadian = /^\d{2}[A-Z]{2}\d{3}$/.test(site)
    if (!canadian && !/^\d{8,15}$/.test(site)) return null
    return {
      site: site,
      linkOnly: canadian,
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
