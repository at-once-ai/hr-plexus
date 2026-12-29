# 기존 앱 DB와 분리된 일회용 PostgreSQL 18 클러스터에서 검증한다.
$ErrorActionPreference = 'Stop'
$pgBin = 'C:/Program Files/PostgreSQL/18/bin'
if (-not (Test-Path "$pgBin/pg_ctl.exe")) { throw 'PostgreSQL 18 설치가 필요합니다. 설치되지 않은 PC에서는 CI PostgreSQL 시험을 사용하세요.' }
$pgRoot = Join-Path (Resolve-Path .data) ('pg-test-' + [guid]::NewGuid().ToString('N'))
$pgData = Join-Path $pgRoot 'cluster'
$pgPassFile = Join-Path $pgRoot 'init-password'
$pgPort = Get-Random -Minimum 33000 -Maximum 48000
$pgPassword = [guid]::NewGuid().ToString('N')
$previousPassword = $env:PGPASSWORD
$previousUrl = $env:POSTGRES_TEST_URL
$previousCost = $env:BCRYPT_COST
$started = $false
$result = 1
New-Item -ItemType Directory -Path $pgRoot | Out-Null
try {
    [IO.File]::WriteAllText($pgPassFile, $pgPassword)
    try {
        & "$pgBin/initdb.exe" -D $pgData -U postgres -A scram-sha-256 --pwfile=$pgPassFile -E UTF8 --locale=C
        if ($LASTEXITCODE) { throw '시험 클러스터 초기화 실패' }
    } finally { Remove-Item -LiteralPath $pgPassFile }
    & "$pgBin/pg_ctl.exe" -D $pgData -l (Join-Path $pgRoot 'server.log') -o "-h 127.0.0.1 -p $pgPort" -w start
    if ($LASTEXITCODE) { throw '시험 서버 시작 실패' }
    $started = $true
    $env:PGPASSWORD = $pgPassword
    & "$pgBin/createdb.exe" -h 127.0.0.1 -p $pgPort -U postgres hr_plexus_test
    if ($LASTEXITCODE) { throw '시험 DB 생성 실패' }
    $env:POSTGRES_TEST_URL = "postgresql://postgres@127.0.0.1:${pgPort}/hr_plexus_test"
    $env:BCRYPT_COST = '4'
    npm run test:postgres
    $result = $LASTEXITCODE
} finally {
    if ($started) {
        try { & "$pgBin/pg_ctl.exe" -D $pgData -m fast -w stop } catch {}
    }
    $env:PGPASSWORD = $previousPassword
    $env:POSTGRES_TEST_URL = $previousUrl
    $env:BCRYPT_COST = $previousCost
    if ($env:KEEP_PG_TEST_DATA -ne '1' -and (Test-Path -LiteralPath $pgRoot)) {
        for ($i = 0; $i -lt 5 -and (Test-Path -LiteralPath $pgRoot); $i++) {
            try {
                Remove-Item -LiteralPath $pgRoot -Recurse -Force -ErrorAction Stop
            } catch {
                Start-Sleep -Milliseconds 300
            }
        }
    }
}
exit $result
