param(
    [int]$Port = 18843,
    [string]$Python = 'python',
    [string]$DataDir = ''
)

$launchArguments = @((Join-Path $PSScriptRoot 'run.py'), '--port', $Port)
if ($DataDir) { $launchArguments += @('--data-dir', $DataDir) }
& $Python @launchArguments
exit $LASTEXITCODE
