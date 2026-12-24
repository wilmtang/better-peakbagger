# Variable time to first byte for 3DEP slope exports

**Draft for USGS support · December 24, 2026**

Could you help identify why some small [3DEP ImageServer](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer)
exports take several seconds to start responding? We want to preserve
the current slope product, minimize duplicate work and keep request volume
bounded. The examples use two fixed public areas in the Washington Cascades.

## Observations

At 08:22:17–08:22:27 UTC on December 24, 2026, Chrome received 18
successful PNGs over one HTTP/2 connection. All reported
`X-Cache: Miss from cloudfront` at SEA900-P2. We measured from the end
of sending each request to the first response headers, excluding the
application's own request queue. Eight took 137–192 ms and ten took
2,367–4,184 ms. Reading each body took at most 5.4 ms in the browser.
These observations include transit. We cannot separate rendering from
server queueing or upstream caching from the client side.

| Example export at z12 | First headers | PNG bytes |
| --- | ---: | ---: |
| (675,1421) | 153 ms | 29,926 |
| (675,1420) | 3,474 ms | 18,907 |
| (676,1421) | 4,184 ms | 22,532 |
| (682,1420) | 3,551 ms | 12,500 |

The responses included ETags and `Cache-Control: max-age=43200`. A
fresh browser profile at 08:37 UTC received CloudFront hits for all
18 URLs with Age 873–883 s. First headers then took 15–72 ms. We
observed no rate limits on either run.

## Reproduction

Use [this exact slow export](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage?bbox=-13423565.159329513%2C6124746.202434603%2C-13413781.21970901%2C6134530.142055105&bboxSR=3857&imageSR=3857&size=256%2C256&format=png32&f=image&renderingRule=%7B%22rasterFunction%22%3A%22Colormap%22%2C%22rasterFunctionArguments%22%3A%7B%22Colormap%22%3A%5B%5B1%2C245%2C220%2C76%5D%2C%5B2%2C240%2C151%2C48%5D%2C%5B3%2C218%2C67%2C51%5D%2C%5B4%2C151%2C51%2C126%5D%2C%5B5%2C70%2C45%2C112%5D%5D%2C%22Raster%22%3A%7B%22rasterFunction%22%3A%22Remap%22%2C%22rasterFunctionArguments%22%3A%7B%22InputRanges%22%3A%5B20%2C30%2C30%2C35%2C35%2C40%2C40%2C45%2C45%2C91%5D%2C%22OutputValues%22%3A%5B1%2C2%2C3%2C4%2C5%5D%2C%22AllowUnmatched%22%3Afalse%2C%22Raster%22%3A%7B%22rasterFunction%22%3A%22Slope+Degrees%22%7D%7D%7D%7D%7D&interpolation=RSP_NearestNeighbor) or reconstruct the requests below.
The geographic inputs are XYZ zoom 12, columns 674–676 then 680–682,
rows 1420–1422. For each 3 × 3 view we request the center, north,
west, east, south, northwest, northeast, southwest and southeast tiles
as slots become available, with at most four outstanding requests.
No credentials, referrer, cache buster or special cache mode is used.

For column x and row y let s = 40075016.68557849 / 4096 and
h = 20037508.342789244. Use bbox (−h + x·s, h − (y+1)·s,
−h + (x+1)·s, h − y·s), bboxSR and imageSR 3857, size 256 × 256,
format png32, f=image and interpolation RSP_NearestNeighbor.
The exact renderingRule is below.

```json
{"rasterFunction":"Colormap","rasterFunctionArguments":{"Colormap":[[1,245,220,76],[2,240,151,48],[3,218,67,51],[4,151,51,126],[5,70,45,112]],"Raster":{"rasterFunction":"Remap","rasterFunctionArguments":{"InputRanges":[20,30,30,35,35,40,40,45,45,91],"OutputValues":[1,2,3,4,5],"AllowUnmatched":false,"Raster":{"rasterFunction":"Slope Degrees"}}}}}
```

## Questions

1. Can service timings distinguish a wait for capacity from raster reads,
   slope computation, color mapping or another stage on a miss?
2. Is there a supported way to reuse identical rendered exports across
   edge locations or combine simultaneous identical misses while respecting
   source revisions, validators and cache lifetime?
3. Could you benchmark these exact requests on a miss with warm underlying
   elevation rasters and available capacity? We would like to understand
   whether a first byte within one second is feasible without changing
   resolution, interpolation, classification or no-data handling.
