$ErrorActionPreference = 'Stop'
$Mode = '__MODE__'
$DataRoot = Join-Path $env:LOCALAPPDATA 'gg.optigods.desktop\process-reducer'
$StatePath = Join-Path $DataRoot 'services.json'
$EventsPath = Join-Path $DataRoot 'events.json'
$Targets = @(
    @{ Name = 'DSAService'; Vendor = 'Intel'; Path = '\intel\driver and support assistant\' },
    @{ Name = 'DSAUpdateService'; Vendor = 'Intel'; Path = '\intel\driver and support assistant\' },
    @{ Name = 'SurSvc'; Vendor = 'Intel'; Path = '\intel\sur\' },
    @{ Name = 'IntelCollectorService'; Vendor = 'Intel'; Path = '\intel\' },
    @{ Name = 'LGHUBUpdaterService'; Vendor = 'Logitech'; Path = '\lghub\' },
    @{ Name = 'LogiOptionsPlusUpdaterService'; Vendor = 'Logitech'; Path = '\logioptionsplus\' }
)
$Logs = [System.Collections.Generic.List[string]]::new()

function Write-Events {
    param([string[]]$Items)
    New-Item -ItemType Directory -Path $DataRoot -Force | Out-Null
    $temp = "$EventsPath.tmp"
    [IO.File]::WriteAllText($temp, (ConvertTo-Json -InputObject @($Items) -Depth 4 -Compress), [Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temp -Destination $EventsPath -Force
}

function Write-State {
    param([bool]$Enabled, [bool]$RestorePending, [object[]]$Services, [string[]]$Items)
    New-Item -ItemType Directory -Path $DataRoot -Force | Out-Null
    $state = @{
        version = 1
        enabled = $Enabled
        restore_pending = $RestorePending
        services = @($Services)
        updated_at = (Get-Date).ToString('o')
    }
    $temp = "$StatePath.tmp"
    [IO.File]::WriteAllText($temp, (ConvertTo-Json -InputObject $state -Depth 8 -Compress), [Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temp -Destination $StatePath -Force
    Write-Events -Items $Items
}

function Get-ServiceExecutable {
    param([string]$CommandLine)
    $expanded = [Environment]::ExpandEnvironmentVariables($CommandLine).Trim()
    if ($expanded -match '^"([^"]+\.exe)"') { return $Matches[1] }
    if ($expanded -match '^(.+?\.exe)(?:\s|$)') { return $Matches[1].Trim() }
    throw 'The service executable path could not be safely parsed.'
}

function Get-VerifiedTarget {
    param([hashtable]$Rule)
    $service = Get-CimInstance Win32_Service -Filter "Name='$($Rule.Name)'" -ErrorAction SilentlyContinue
    if (-not $service) { return $null }
    $path = Get-ServiceExecutable -CommandLine ([string]$service.PathName)
    $fullPath = [IO.Path]::GetFullPath($path)
    if ($fullPath.ToLowerInvariant() -notlike "*$($Rule.Path)*") {
        throw "$($Rule.Name) is outside its reviewed vendor folder; it was left unchanged."
    }
    if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
        throw "$($Rule.Name) executable is missing; it was left unchanged."
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $fullPath -ErrorAction Stop
    if ($signature.Status -ne 'Valid' -or -not $signature.SignerCertificate -or
        $signature.SignerCertificate.Subject -notmatch [regex]::Escape($Rule.Vendor)) {
        throw "$($Rule.Name) did not have a valid $($Rule.Vendor) signature; it was left unchanged."
    }
    return @{ Service = $service; Path = $fullPath }
}

function Test-InstallerRunning {
    $blocked = @('msiexec', 'dsa_installer', 'dsauninstaller', 'dsa_uninstaller', 'lghub_installer', 'logioptionsplus_installer')
    foreach ($name in $blocked) {
        if (Get-Process -Name $name -ErrorAction SilentlyContinue) { return $true }
    }
    return $false
}

function Restore-ExactServiceState {
    param([object]$Entry)
    if (Test-InstallerRunning) {
        throw 'An installer is running; the saved service state was not changed during installation.'
    }
    $rule = @($Targets | Where-Object { $_.Name -eq [string]$Entry.name }) | Select-Object -First 1
    if (-not $rule) { throw "Saved service name '$($Entry.name)' is not in the fixed restore list." }
    $verified = Get-VerifiedTarget -Rule $rule
    if (-not $verified) { throw "$($Entry.name) is no longer installed; no service was recreated." }
    if ($verified.Path -ne [string]$Entry.path) {
        throw "$($Entry.name) executable path changed since the backup; its old settings were not applied to a different service binary."
    }
    $service = $verified.Service
    $registryPath = "HKLM:\SYSTEM\CurrentControlSet\Services\$($rule.Name)"
    $mode = switch ([string]$Entry.start_mode) {
        'Auto' { 'Automatic' }
        'Manual' { 'Manual' }
        'Disabled' { 'Disabled' }
        default { throw "Saved startup mode for $($rule.Name) is invalid." }
    }
    Set-Service -Name $rule.Name -StartupType $mode -ErrorAction Stop
    if ($Entry.delayed_exists -eq $true) {
        New-ItemProperty -LiteralPath $registryPath -Name DelayedAutoStart -PropertyType DWord -Value ([int]$Entry.delayed_value) -Force -ErrorAction Stop | Out-Null
    } elseif (Test-Path -LiteralPath $registryPath) {
        Remove-ItemProperty -LiteralPath $registryPath -Name DelayedAutoStart -ErrorAction SilentlyContinue
    }
    if ($Entry.was_running -eq $true) {
        if ((Get-Service -Name $rule.Name -ErrorAction Stop).Status -ne 'Running') {
            Start-Service -Name $rule.Name -ErrorAction Stop
        }
    } elseif ((Get-Service -Name $rule.Name -ErrorAction Stop).Status -ne 'Stopped') {
        Stop-Service -Name $rule.Name -ErrorAction Stop
    }
    $after = Get-CimInstance Win32_Service -Filter "Name='$($rule.Name)'" -ErrorAction Stop
    $delayedNow = 0
    try { $delayedNow = [int](Get-ItemPropertyValue -LiteralPath $registryPath -Name DelayedAutoStart -ErrorAction Stop) } catch {}
    if ($after.StartMode -ne [string]$Entry.start_mode -or
        ($Entry.delayed_exists -eq $true -and $delayedNow -ne [int]$Entry.delayed_value) -or
        ((Get-Service -Name $rule.Name -ErrorAction Stop).Status -eq 'Running') -ne ($Entry.was_running -eq $true)) {
        throw "Restore readback failed for $($rule.Name)."
    }
}

try {
    New-Item -ItemType Directory -Path $DataRoot -Force | Out-Null
    if ($Mode -eq 'Enable') {
        if (Test-Path -LiteralPath $StatePath) {
            $existing = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json -ErrorAction Stop
            if ($existing.enabled -eq $true) {
                Write-Output 'Background mode is already enabled.'
                exit 0
            }
            if ($existing.restore_pending -eq $true) {
                throw 'A previous service restore is incomplete. Turn the mode off and retry restore first.'
            }
        }
        $records = [System.Collections.Generic.List[object]]::new()
        foreach ($rule in $Targets) {
            try {
                $verified = Get-VerifiedTarget -Rule $rule
                if (-not $verified) { $Logs.Add("$($rule.Name) is not installed; skipped."); continue }
                if (Test-InstallerRunning) { $Logs.Add("An installer is running; $($rule.Name) was left unchanged."); continue }
                $service = $verified.Service
                $registryPath = "HKLM:\SYSTEM\CurrentControlSet\Services\$($rule.Name)"
                $delayedExists = $false
                $delayedValue = 0
                try {
                    $delayedValue = [int](Get-ItemPropertyValue -LiteralPath $registryPath -Name DelayedAutoStart -ErrorAction Stop)
                    $delayedExists = $true
                } catch {}
                $records.Add(@{
                    name = $rule.Name
                    path = $verified.Path
                    vendor = $rule.Vendor
                    start_mode = [string]$service.StartMode
                    delayed_exists = $delayedExists
                    delayed_value = $delayedValue
                    was_running = ($service.State -eq 'Running')
                })
            } catch { $Logs.Add("$($rule.Name) skipped: $($_.Exception.Message)") }
        }
        # Persist every original setting before the first service is changed.
        Write-State -Enabled $true -RestorePending $false -Services $records.ToArray() -Items $Logs.ToArray()
        foreach ($entry in $records) {
            try {
                $rule = @($Targets | Where-Object { $_.Name -eq [string]$entry.name }) | Select-Object -First 1
                $verified = Get-VerifiedTarget -Rule $rule
                if (-not $verified -or $verified.Path -ne $entry.path) { throw 'Service identity changed after the backup was saved.' }
                if ((Get-Service -Name $rule.Name -ErrorAction Stop).Status -ne 'Stopped') {
                    Stop-Service -Name $rule.Name -ErrorAction Stop
                }
                Set-Service -Name $rule.Name -StartupType Disabled -ErrorAction Stop
                $after = Get-CimInstance Win32_Service -Filter "Name='$($rule.Name)'" -ErrorAction Stop
                if ($after.StartMode -ne 'Disabled' -or (Get-Service -Name $rule.Name).Status -ne 'Stopped') {
                    throw 'Windows did not verify the disabled and stopped state.'
                }
                $Logs.Add("$($rule.Name) stopped and disabled; original state is saved for restore.")
            } catch { $Logs.Add("$($entry.name) was not fully disabled: $($_.Exception.Message)") }
        }
        Write-State -Enabled $true -RestorePending $false -Services $records.ToArray() -Items $Logs.ToArray()
        exit 0
    }

    if ($Mode -eq 'Disable') {
        if (-not (Test-Path -LiteralPath $StatePath)) {
            Write-Events -Items @('Background mode was already off; no saved service changes were found.')
            exit 0
        }
        $saved = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json -ErrorAction Stop
        if ($saved.version -ne 1 -or -not ($saved.services -is [array] -or $null -eq $saved.services)) {
            throw 'The saved service backup is invalid; no service was changed.'
        }
        $errors = [System.Collections.Generic.List[string]]::new()
        foreach ($entry in @($saved.services)) {
            try {
                Restore-ExactServiceState -Entry $entry
                $Logs.Add("$($entry.name) restored to its saved startup, delayed-start, and running state.")
            } catch { $errors.Add("$($entry.name): $($_.Exception.Message)") }
        }
        if ($errors.Count -eq 0) {
            Remove-Item -LiteralPath $StatePath -Force
            Write-Events -Items $Logs.ToArray()
            exit 0
        }
        foreach ($errorText in $errors) { $Logs.Add("RESTORE FAILED: $errorText") }
        Write-State -Enabled $false -RestorePending $true -Services @($saved.services) -Items $Logs.ToArray()
        exit 5
    }
    throw 'Unknown process-reducer service mode.'
} catch {
    $Logs.Add("ERROR: $($_.Exception.Message)")
    try { Write-Events -Items $Logs.ToArray() } catch {}
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
