$parts=(Get-Content evidence/verifiedPCB.json -Raw -Encoding UTF8|ConvertFrom-Json).value.psobject.Properties | ForEach-Object { [PSCustomObject]@{code=$_.Value[0];model=$_.Value[1]} } | Group-Object code
$result=$parts | ForEach-Object -Parallel {
 $code=$_.Name
 $model=$_.Group[0].model -replace '[^a-zA-Z0-9.-]',''
 $url="https://jlcpcb.com/partdetail/$model/$code"
 $stock=$null
 try {
 $h=(Invoke-WebRequest -Uri $url -TimeoutSec 20).Content.Replace('\"','"')
 $i=$h.IndexOf('"componentInfo":{"componentCode":"'+$code+'"')
 if($i -ge 0 -and $h.Substring($i, [math]::Min(18000,$h.Length-$i)) -match '"overseasStockCount":(\d+)'){$stock=[int]$Matches[1]}
 } catch {Write-Warning $code}
 [PSCustomObject]@{code=$code;qty=$_.Count;stock=$stock;url=$url}
} -ThrottleLimit 4
$result|Sort-Object code|Export-Csv stock.csv -NoTypeInformation -Encoding UTF8
$result|Format-Table code,qty,stock
