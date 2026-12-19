param([string]$OutputDirectory = 'release')

$ErrorActionPreference = 'Stop'
$package = Get-Content -LiteralPath "$PSScriptRoot/../package.json" -Raw -Encoding utf8 | ConvertFrom-Json
$version = $package.version
$prefix = "charging-pile-simulator-v$version-windows-x64"
$setup = Get-Item -LiteralPath (Join-Path $OutputDirectory "$prefix-setup.exe")
$portable = Get-Item -LiteralPath (Join-Path $OutputDirectory "$prefix-portable.exe")
foreach ($file in @($setup, $portable)) {
  if ($file.Length -lt 10000000) { throw "Invalid executable size: $($file.Name)" }
}

$app = Get-Item -LiteralPath (Join-Path $OutputDirectory 'win-unpacked/ykc-charger-simulator.exe')
if ($app.VersionInfo.ProductName -cne $package.productName) { throw 'Incorrect Windows product name' }
if ($app.VersionInfo.ProductVersion -notin @($version, "$version.0")) { throw 'Incorrect Windows app version' }
$resources = Join-Path $OutputDirectory 'win-unpacked/resources'
if (!(Test-Path -LiteralPath (Join-Path $resources 'app.asar') -PathType Leaf)) { throw 'App archive not found' }
$source = $package.build.win.publish
$runtimeConfig = Get-Content -LiteralPath (Join-Path $resources 'app-update.yml') -Raw
foreach ($key in @('provider', 'owner', 'repo')) {
  if ($runtimeConfig -notmatch "(?m)^${key}: $([regex]::Escape($source.$key))\r?$") { throw "Incorrect updater $key" }
}
if ($runtimeConfig -match '(?im)^\s*(?:token|authorization):') { throw 'Updater configuration contains credentials' }

$metadata = Get-Content -LiteralPath (Join-Path $OutputDirectory 'latest.yml') -Raw
$sha512 = [Convert]::ToBase64String([Convert]::FromHexString((Get-FileHash -LiteralPath $setup.FullName -Algorithm SHA512).Hash))
$expected = @{ version = $version; url = $setup.Name; path = $setup.Name; sha512 = $sha512 }
foreach ($field in $expected.GetEnumerator()) {
  $pattern = "(?m)^\s*(?:- )?$($field.Key): $([regex]::Escape($field.Value))\r?$"
  if ($metadata -cnotmatch $pattern) { throw "Update metadata does not match the installer ($($field.Key))" }
}
Write-Output "Verified $($app.VersionInfo.ProductName) v$version and SHA-512 of the Windows installer."
