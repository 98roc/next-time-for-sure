<#
.SYNOPSIS
Build locally, push to Harbor and update the production Kubernetes deployments.
.DESCRIPTION
Check is read-only. Validate builds images locally without pushing or deploying.
Use -LegacyDocker only for the retired Docker deployment workflow.
#>
param(
    [ValidateSet('Prepare', 'Check', 'Validate', 'Deploy', 'InitAdmin')]
    [string]$Action = 'Deploy',
    [string]$Config = '',
    [string]$V2Cutover = '',
    [string]$Python = 'python',
    [ValidateSet('All', 'Api', 'Web')]
    [string]$Target = 'All',
    [switch]$LegacyDocker
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$dependencyRoot = Join-Path $projectRoot '.cache\deploy-tools'
Push-Location $projectRoot
try {
    if (-not $LegacyDocker) {
        if (-not $Config) { $Config = '.deploy.k8s.local' }
        if ($V2Cutover -or $Action -in @('Prepare', 'InitAdmin')) {
            throw 'Legacy actions are not supported on Kubernetes.'
        }
        & $Python -B -u 'scripts/deployment/release.py' $Action $Target $Config
        if ($LASTEXITCODE -ne 0) { throw 'Kubernetes release failed. Check the last completed stage.' }
        return
    }
    if ($Target -ne 'All') { throw 'Legacy deployment does not support individual targets.' }
    if (-not $Config) { $Config = '.deploy.production.local' }
    if (-not (Test-Path (Join-Path $dependencyRoot 'paramiko\__init__.py'))) {
        & $Python -m pip install --target $dependencyRoot 'paramiko==5.0.0' --disable-pip-version-check
        if ($LASTEXITCODE -ne 0) { throw 'Cannot install deployment SSH dependency.' }
    }
    $deployArguments = @('scripts/deployment/deploy.py', $Action, '--config', $Config)
    if ($V2Cutover) { $deployArguments += @('--v2-cutover', $V2Cutover) }
    & $Python @deployArguments
    if ($LASTEXITCODE -ne 0) { throw 'Deployment command failed; see the preceding diagnostic.' }
} finally { Pop-Location }
