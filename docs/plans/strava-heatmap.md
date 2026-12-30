# Strava Global Heatmap overlay

**Implemented on `feature/strava-heatmap`, not released.** Overlays → Strava
heatmap shows where people hike, run, ride, ski, climb and paddle over the
selected base map: on native maps, Full Screen, 3D and the standalone peak map.
It is experimental: its switch in Settings is off by default, and so is the
overlay. Each user grants the browser permission themselves, and Strava sees their own
sign-in.

**Read before releasing:** Strava's terms prohibit this. A user's browser
permission does not change that.

## Decision and risk

[Strava's terms, section 19](https://www.strava.com/legal/terms) (in force
since September 28, 2026) restrict automated access through browser extensions,
even when signed in. The [public API](https://developers.strava.com/docs/reference/)
has no heatmap endpoint, which matches
[Strava's own answer](https://communityhub.strava.com/developers-api-7/global-heatmap-api-2100).
The first version of this plan therefore made Strava's authorization a
condition for connecting any tiles.

On December 29, 2026 the owner asked for the overlay to be built with users
granting the permission. The build went ahead without Strava's authorization.
The browser grant answers whether *the user* lets the extension reach Strava.
It does not answer whether Strava allows it. Shipping means accepting that:

- Strava may ask for removal, or block these requests at any time.
- A complaint could take down the store listing for the whole extension.
- Strava may limit or suspend accounts whose sessions request tiles this way.
- The tile address is undocumented and can change without notice.

Asking Strava for permission remains the way to remove the first three.

## What shipped

| Question | Answer |
| --- | --- |
| Permission | One optional origin, `https://content-a.strava.com/*`. No `cookies` permission, no header rewriting, no `www.strava.com` access. |
| Sign-in | The worker's `fetch` includes credentials, so the browser attaches the user's Strava cookies. No extension code reads, copies or stores them. |
| Asking | The **Allow** click requests access. Where the browser refuses a prompt from a web page, Allow opens the packaged `strava-heatmap/access.html`, whose own click asks. |
| Switch | `stravaHeatmap` in `src/settings/experimental-features.ts`, off by default. Off hides the row on every map, makes the worker refuse tiles and gives the permission back. |
| Sports | Five groups that open to 15 single sports, up to six at once, chosen by the owner on December 29, 2026 from mocks. `run`, Strava's name for all foot sports, starts on. Ids come from the reference extension's list. |
| Layer | Grayscale tiles for each picked sport, drawn into one layer. Zoom 8–15, enlarged beyond. 60% opacity, above slope and below custom layers. |
| Color | One dark-to-bright ramp for each group, from one table that also makes the menu's swatches. Tiles are colored at native resolution before scaling, so narrow paths stay visible. |
| Point readings | None. Strava documents no calibrated value, so right-click makes no heatmap request. |

[Map documentation](../map-layers.md#strava-heatmap) describes the behavior and
[Privacy](../../PRIVACY.md#browser-permissions) the data flow.

Left out: user-chosen palettes, ball sports, skating and similar, `@2x` tiles, the signed-out low-zoom
tiles, automatic cookie renewal and a separate **Open this area in Strava**
link. The overlay's settings link to Strava's own heatmap page instead.

The [julcnx extension](https://github.com/julcnx/strava-heatmap-extension/tree/55acbb66f9d9aa8de99fddc4d2b160111d37ab88)
was the reference for the tile address, zoom limit and 512-pixel tiles. Its
[cookie copying](https://github.com/julcnx/strava-heatmap-extension/blob/55acbb66f9d9aa8de99fddc4d2b160111d37ab88/src/background/credentials.js)
and [header rules](https://github.com/julcnx/strava-heatmap-extension/blob/55acbb66f9d9aa8de99fddc4d2b160111d37ab88/src/background/rules.js)
were not adopted.

## Known limits

- Tiles need Strava's heatmap page opened now and then. The worker could open it
  unseen only with a second optional origin, `www.strava.com`, which would reach
  the user's whole Strava account. That was not adopted.
- After a grant, a script on a Peakbagger page can ask the bridge for heatmap
  tiles and so learn whether the user is signed in to Strava. It gets tile
  images only, never a cookie, address or account detail. BC parcels have the
  same shape of exposure without the session.
- A user who already granted access to all HTTPS sites sees no prompt. The
  overlay still stays off until they turn it on.
- Revoking access stops new requests. Tiles already painted stay until the map
  moves or the overlay is turned off.
- Private windows are refused. The worker would otherwise use the ordinary
  profile's Strava session there.
- Firefox containers are not followed: the worker uses the default container's
  Strava sign-in. **Open Strava** opens the page in the tab's own container, so
  it cannot help there.
- A return is missed when focus was inside a map frame and the other window never
  covered this one. Leaving through **Open Strava** is always noticed.

## Before release

Fixtures and synthetic tiles cannot prove these. The owner has to check them
with a signed-in Strava account, in Chrome and Firefox:

1. Tiles load after a real permission prompt, and line up with Strava's own map
   at the same place.
2. What Strava returns for an area with no activity. The request asks for an
   empty answer (`missing=empty`). A 404 is treated as a failure.
3. How long tile access lasts (about a day is inferred, not measured). On
   2026-12-29 the owner found that a Strava sign-in alone is refused and that
   opening Strava's heatmap page starts the tiles loading. The overlay now sends
   the user there and reloads when they return.
4. Zoom 15 is really the closest native zoom.
5. Every listed sport id returns tiles, and each group's colors stay readable on
   real heat. Quiet climbing approaches are faint on dark satellite imagery.
6. The browser sends Strava's cookies from the worker. A synthetic probe did in
   Chrome for Testing 161 and Firefox 162; Strava's own cookie settings were
   not observed.

Store privacy declarations need the viewed area and the account association
added when this ships.
