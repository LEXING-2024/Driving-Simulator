param(
  [Parameter(Mandatory=$true)][string]$Query,
  [Parameter(Mandatory=$true)][string]$Out,
  [int]$MinBytes = 200000
)
$eps = @(
  'https://z.overpass-api.de/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
  'https://overpass-api.de/api/interpreter'
)
$part = "$Out.part"
for ($i = 0; $i -lt 12; $i++) {
  $ep = $eps[$i % 3]
  if (Test-Path -LiteralPath $part) { Remove-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue }
  & curl.exe -sS -m 600 -A "ZhaoqingDrive/1.0" --data-urlencode "data=$Query" $ep -o $part -w ("[try $i] http=%{http_code} size=%{size_download} t=%{time_total}`n")
  if (Test-Path -LiteralPath $part) {
    $sz = (Get-Item -LiteralPath $part).Length
    if ($sz -gt $MinBytes) {
      Move-Item -LiteralPath $part -Destination $Out -Force
      Write-Output "OK $Out $sz bytes"
      exit 0
    }
  }
  Start-Sleep -Seconds (8 * ($i + 1))
}
Write-Output "FAILED $Out"
exit 1
