# Outdoor Embeds

Three dependency-free, keyless embeddable widgets for outdoor conditions data: a
**USGS river gauge card**, an **Open-Meteo surf and marine forecast card**, and a
**Go/No-Go conditions card**.

Each one is a single `<script>` tag and a `<div>`. No build step, no framework, no
bundler, no API key, no npm install. Together they are about 60KB of plain ES5,
and each renders into a Shadow DOM so it neither inherits your page's CSS nor
leaks into it.

**[Live demo](https://great-outdoor-hubs.github.io/outdoor-embeds/)** with real
gauges and real forecasts, fetched in your browser.

They are the widgets that power the embed panels on the
[Great Outdoor Hubs](https://greatoutdoorhubs.com) network, published here so
anyone can self-host or adapt them.

## Why you might want these

The river and surf widgets talk **directly to the public data source from the
visitor's browser**. There is no key to rotate and nothing to rate-limit. Put one
on a club page or a trip report and it keeps working whether or not our servers
do.

Two extras come from a Great Outdoor Hubs site, and only when the script is
served from one or `data-href` points at one: a background photo of the water,
and on the river card the National Weather Service flood status. Otherwise the
widget never contacts our servers, and the card renders without them.

| Widget | Data source | Needs a backend? |
|---|---|---|
| `river-gauge.js` | [USGS Water Services](https://waterservices.usgs.gov/) | No |
| `surf-forecast.js` | [Open-Meteo Marine](https://open-meteo.com/en/docs/marine-weather-api) | No |
| `conditions.js` | A Great Outdoor Hubs host | **Yes**, see below |

## Install

Point a script tag at jsDelivr, which serves straight from this repo:

```html
<script async src="https://cdn.jsdelivr.net/gh/Great-Outdoor-Hubs/outdoor-embeds@1/src/river-gauge.js"></script>
```

Or download the file from `src/` and serve it yourself. Both work identically.

> ### Set `data-href` and `data-brand` when loading from a CDN
>
> Each widget renders a "read more" link, and by default it derives both the link
> target and the attribution label from **the origin serving the script**. That is
> the right default when you self-host, but it is wrong when you load from
> jsDelivr: you get a link to `https://cdn.jsdelivr.net` labelled "Cdn", which is
> a dead end for your visitors.
>
> So on a CDN install, always set both:
>
> ```html
> <div class="goh-river-gauge"
>      data-site="04292201"
>      data-name="Lamoille River"
>      data-href="https://your-site.example/rivers/lamoille"
>      data-brand="Your Site"></div>
> ```
>
> Every example below sets them for this reason.

## River gauge

Live streamflow for any USGS gauge, with a 7-day sparkline.

```html
<div class="goh-river-gauge"
     data-name="Lamoille River"
     data-site="04292201"
     data-href="https://your-site.example/rivers/lamoille"
     data-brand="Your Site"></div>
<script async src="https://cdn.jsdelivr.net/gh/Great-Outdoor-Hubs/outdoor-embeds@1/src/river-gauge.js"></script>
```

| Attribute | Required | Description |
|---|---|---|
| `data-site` | **yes** | USGS site number, for example `04292201`. Find one at [USGS Water Services](https://waterservices.usgs.gov/). A Water Survey of Canada station (`05MJ003`) renders a plain link to `data-href`, since USGS does not carry it |
| `data-name` | no | Display name. Falls back to the name USGS reports |
| `data-href` | no | Where the card's link points. Defaults to the script's origin |
| `data-variant` | no | `flow` (default) for the full card, or `now` for a one-line badge |
| `data-theme` | no | `light` (default), `dark`, or `auto` to follow the visitor's OS setting |
| `data-accent` | no | CSS color for the accent. Defaults to `#0e7490` |
| `data-brand` | no | Attribution label. Defaults to the serving domain |

> **Self-hosting note:** the default brand label is the first label of the
> serving hostname, so `paddlinghubs.com` becomes "Paddlinghubs" but
> `www.my-club.org.uk` becomes "My-club" and an IP address becomes something like
> "127". If you serve these from anywhere other than a domain whose first label
> is your name, set `data-brand` explicitly.

The widget asks USGS for instantaneous values for the current reading, and for
daily values for the sparkline. **Only the first is required.** The daily endpoint
503s transiently and a missing sparkline is not worth taking the card down for, so
that failure is swallowed and the card renders without it. When a Great Outdoor
Hubs site is in reach (see above), it also loads the river photo and asks that
site for the gauge's flood status. The card never waits for either.

## Surf and marine forecast

A 7-day wave forecast for any coordinate.

```html
<div class="goh-surf-forecast"
     data-name="Ocean Beach"
     data-lat="37.76"
     data-lng="-122.51"
     data-href="https://your-site.example/surf/ocean-beach"
     data-brand="Your Site"></div>
<script async src="https://cdn.jsdelivr.net/gh/Great-Outdoor-Hubs/outdoor-embeds@1/src/surf-forecast.js"></script>
```

| Attribute | Required | Description |
|---|---|---|
| `data-lat` / `data-lng` | **yes** | Coordinates. Open-Meteo Marine is ocean-only, so inland points return nothing |
| `data-name` | no | Display name for the spot |
| `data-href` | no | Where the card's link points |
| `data-variant` | no | `forecast` (default) for the 7-day card, or `now` for a one-line badge |
| `data-theme` | no | `light` (default), `dark`, or `auto` |
| `data-accent` | no | CSS color for the accent. Defaults to `#0369a1` |
| `data-brand` | no | Attribution label |

## Conditions card

A Go/No-Go score for a listing, with the top drivers and a week-ahead strip.

**This one is different from the other two: it reads a Great Outdoor Hubs
endpoint** (`/api/conditions/:id` on the origin serving the script), so it only
works when served from one of our hosts. It is included here for completeness and
because the rendering, theming and fallback logic are worth reading, but it is not
a standalone component the way the river and surf widgets are.

| Attribute | Required | Description |
|---|---|---|
| `data-site` | **yes** | The listing id on the serving host |
| `data-variant` | no | Score card (default), `forecast` for the 7-day table, or `now` for a badge |
| `data-theme` / `data-accent` / `data-brand` / `data-href` / `data-name` | no | As above |

## The fallback link

Every example pairs the `<div>` with a plain `<a>`:

```html
<div class="goh-river-gauge" data-site="04292201"
     data-href="https://paddlinghubs.com/rivers/lamoille"></div>
<a href="https://paddlinghubs.com/rivers/lamoille">Lamoille River flow</a>
<script async src=".../river-gauge.js"></script>
```

That anchor is deliberate. If the script is blocked, fails, or simply has not run
yet, the visitor still gets a working link instead of an empty box. The widget
replaces the `<div>` and leaves the `<a>` alone, so it costs nothing when things
work. Keep it, change it, or drop it as you like.

## Themes

`data-theme="light"` is the default and `dark` is opt-in. **`auto` is never
assumed**, because a widget that silently goes dark inside a light page looks
broken. Dark styling is applied as an additive rule block rather than a rewrite,
so enabling it cannot affect an existing light embed.

## Browser support

Plain ES5 in an IIFE, `fetch`, and `attachShadow`. That is every current browser
and anything back to roughly 2018. There is no polyfill and no transpile step; if
`attachShadow` is missing the widget leaves the fallback link in place.

## Attribution

River data comes from the U.S. Geological Survey and surf data from Open-Meteo.
Both are free and neither requires a key. If you use these widgets, keep the data
source visible somewhere. The default rendering already does.

## Contributing

Issues and pull requests are welcome, particularly for browser bugs and additional
USGS parameter formatting. Note that `src/` is mirrored from an internal monorepo
where these files are canonical, so a merged change gets copied back rather than
edited in place.

## License

MIT. See [LICENSE](LICENSE).
