# voco-input-sh 涓€閿悓姝ヨ剼鏈?# 鐢ㄦ硶锛氬湪 packages\voco-input-sh 鐩綍涓嬫墽琛? powershell -ExecutionPolicy Bypass -File sync.ps1
# 浣滅敤锛氭妸婧愭枃浠跺悓姝ュ埌 node_modules 鐨勫疄浣撴嫹璐濓紙涓ゅ蹇呴』涓€鑷达紝鍚﹀垯鏀瑰姩涓嶇敓鏁堬級
$ErrorActionPreference = 'Continue'
$here = $PSScriptRoot
$dst = Join-Path $here '..\..\node_modules\voco-input-sh'

if (-not (Test-Path $dst)) {
    Write-Host "鐩爣涓嶅瓨鍦? $dst" -ForegroundColor Red
    Write-Host '璇峰厛鍦?profiles\web 鐩綍鎵ц: pnpm add "file:./packages/voco-input-sh"' -ForegroundColor Yellow
    exit 1
}

$files = @('package.json', 'lib\index.js', 'lib\client.js')
foreach ($f in $files) {
    $src = Join-Path $here $f
    if (-not (Test-Path $src)) { Write-Host "婧愮己澶? $src" -ForegroundColor Red; continue }
    try {
        Copy-Item $src (Join-Path $dst $f) -Force -ErrorAction Stop
        $same = (Get-FileHash $src).Hash -eq (Get-FileHash (Join-Path $dst $f)).Hash
        Write-Host ("{0,-14} {1}" -f $f, $(if ($same) { 'OK' } else { 'MISMATCH!' })) -ForegroundColor $(if ($same) { 'Green' } else { 'Red' })
    } catch {
        Write-Host ("{0,-14} 琚崰鐢紝璺宠繃锛堝叧闂?dsh web 鍚庡啀鍚屾锛屾垨閲嶆柊 pnpm add锛? -f $f) -ForegroundColor Yellow
    }
}

Write-Host ''
Write-Host '鍚屾瀹屾垚銆傝嫢 package.json 鏈夋敼鍔紙鍚嶇О/鐗堟湰/dsh.client锛夛紝寤鸿鍐嶆墽琛屼竴娆?'
Write-Host '  cd ..\.. && pnpm add "file:./packages/voco-input-sh"'
Write-Host '鏈€鍚庡繀椤婚噸鍚?dsh web 鐢熸晥銆? -ForegroundColor Yellow
