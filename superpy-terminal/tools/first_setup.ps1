# Run with the in-box 64-bit Windows PowerShell. No elevation, PATH, trust or policy changes.
[CmdletBinding()]
param(
    [ValidateSet('Desktop','Browser','Service','Quotes')][string]$Mode='Desktop',
    [switch]$PrepareOnly,
    [switch]$NoUI,
    [switch]$PrivateTools,
    [string]$ToolsRoot=''
)
$ErrorActionPreference = 'Stop'
$env:PSModulePath = [IO.Path]::Combine($env:SystemRoot, 'System32\WindowsPowerShell\v1.0\Modules')
$root = Split-Path -Parent $PSScriptRoot
$desktop = $Mode -eq 'Desktop'
$needsSdk = $desktop -or $Mode -eq 'Quotes'
$stateDir = Join-Path $root '.runtime\setup'
$packageList = Join-Path $root 'requirements-sdk.txt'
$probe = Join-Path $PSScriptRoot 'check_environment.py'
$hostDir = Join-Path $root 'dist\super-powers'
$program = Join-Path $hostDir 'SuperPowers.exe'
$winPS = [IO.Path]::Combine($env:SystemRoot, 'System32\WindowsPowerShell\v1.0\powershell.exe')
. (Join-Path $PSScriptRoot 'setup-view.ps1')

function Get-Digest([string]$Path, [switch]$Long) {
    $h = if ($Long) { [Security.Cryptography.SHA512]::Create() } else { [Security.Cryptography.SHA256]::Create() }
    $stream = [IO.File]::OpenRead($Path)
    try { return [BitConverter]::ToString($h.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
    finally { $stream.Dispose(); $h.Dispose() }
}

function Get-Stamp([string]$Value) {
    $hash = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($Value))).Replace('-', '').ToLowerInvariant() }
    finally { $hash.Dispose() }
}

function Get-HostStamp {
    $sources = @([IO.Directory]::GetFiles((Join-Path $root 'desktop')) | Where-Object {
        [IO.Path]::GetExtension($_) -in '.cs','.ico','.csproj','.manifest','.json'
    } | Sort-Object)
    $sources += @((Join-Path $root 'terminal\web\mark.svg'), (Join-Path $root 'terminal\web\wordmark.svg'))
    return Get-Stamp (($sources | ForEach-Object { Get-Digest $_ }) -join '|')
}

function New-SetupFolder([string]$Path) {
    [void][IO.Directory]::CreateDirectory($Path)
    if ([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint) {
        throw '準備目錄是連結，請使用一般可寫入的本機目錄。'
    }
}

function Enter-SetupLock([string]$Path) {
    $limit = [DateTime]::UtcNow.AddMinutes(30)
    do {
        try { return [IO.File]::Open($Path, 'OpenOrCreate', 'ReadWrite', 'None') }
        catch [IO.IOException] {
            if ([DateTime]::UtcNow -gt $limit) { throw '其他啟動程序仍在準備環境，請稍後再試。' }
            if (-not $script:step) { Show-SetupStep 1 '另一個視窗正在準備環境，完成後會接續啟動。' }
            Update-SetupView
            [Threading.Thread]::Sleep(180)
        }
    } while ($true)
}

function Invoke-SetupChild([string]$File, [string[]]$Arguments, [int]$Seconds=900, [switch]$ProbeOnly) {
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $File
    $info.Arguments = ($Arguments | ForEach-Object { '"' + (($_ -replace '(\\*)"','$1$1\"') -replace '(\\+)$','$1$1') + '"' }) -join ' '
    $info.WorkingDirectory = $stateDir
    $info.CreateNoWindow = $true
    $info.UseShellExecute = $false
    $info.RedirectStandardOutput = $info.RedirectStandardError = $true
    $started = $false
    $p = [Diagnostics.Process]::new()
    $p.StartInfo = $info
    try {
        try { $started = $p.Start() }
        catch { if ($ProbeOnly) { return 99 }; throw 'Windows 無法啟動準備工具，請確認檔案完整及執行權限。' }
        $stdout = $p.StandardOutput.ReadToEndAsync()
        $stderr = $p.StandardError.ReadToEndAsync()
        $limit = [DateTime]::UtcNow.AddSeconds($Seconds)
        while (-not $p.WaitForExit(120)) {
            Update-SetupView
            if ([DateTime]::UtcNow -gt $limit) { throw '這個步驟等候過久，請確認網路與磁碟空間後重試。' }
        }
        $code = $p.ExitCode
        if ($ProbeOnly) { return $code }
        if ($code -ne 0) {
            # Child output may include proxy credentials or absolute private paths.
            $hint = '請確認網路、寫入權限和可用空間。'
            $raw = $stderr.Result + $stdout.Result
            if ($raw -match 'certificate|SSL|TLS|proxy|network|connection|NU1301') { $hint = '請確認網路、代理伺服器及憑證設定。' }
            elseif ($raw -match 'in use|being used|MSB302[17]|used by another process') { $hint = '請關閉仍在使用舊版程式的視窗後重試。' }
            elseif ($raw -match 'hash mismatch|hashes do not match') { $hint = '套件驗證未通過，請確認來源或重新下載專案。' }
            elseif ($raw -match 'too long|MAX_PATH') { $hint = '路徑過長，請移到較短的本機路徑後重試。' }
            elseif ($raw -match 'access.*denied|permission|OS error 5') { $hint = '無法寫入或執行檔案，請確認目錄權限與 Windows 記錄。' }
            throw "$([IO.Path]::GetFileName($File)) 未完成（代碼 $code）。$hint"
        }
    } finally {
        if ($started -and -not $p.HasExited) { $p.Kill(); [void]$p.WaitForExit(5000) }
        $p.Dispose()
    }
}

function Get-Archive($Source, [string]$Name) {
    $path = Join-Path $ToolsRoot $Name
    $isLong = [bool]$Source.sha512
    $expected = if ($isLong) { $Source.sha512 } else { $Source.sha256 }
    if ([IO.File]::Exists($path) -and (Get-Digest $path -Long:$isLong) -eq $expected) { return $path }
    if ($Source.url -notmatch '^https://(github\.com|builds\.dotnet\.microsoft\.com|msedge\.sf\.dl\.delivery\.mp\.microsoft\.com)/') {
        throw '環境工具的來源不符，請重新取得完整專案。'
    }
    $partial = $path + '.partial'
    $client = [Net.WebClient]::new()
    try {
        $limit = [DateTime]::UtcNow.AddMinutes(20)
        $download = $client.DownloadFileTaskAsync([uri]$Source.url, $partial)
        while (-not $download.IsCompleted) {
            if ($script:window -and [IO.File]::Exists($partial)) {
                $size = [Math]::Floor([IO.FileInfo]::new($partial).Length / 1MB)
                $script:window.FindName('Detail').Text = $script:detail + "　已下載 $size MB"
            }
            Update-SetupView
            if ([DateTime]::UtcNow -gt $limit) { throw '下載逾時。' }
            [Threading.Thread]::Sleep(120)
        }
        $download.GetAwaiter().GetResult() | Out-Null
    } catch [OperationCanceledException] { throw }
    catch { throw "從 $(([uri]$Source.url).Host) 下載失敗，請檢查連線後重試。" }
    finally { if ($client.IsBusy) { $client.CancelAsync() }; $client.Dispose() }
    if ((Get-Digest $partial -Long:$isLong) -ne $expected) { throw '下載檔案驗證失敗，未執行。請檢查網路後重試。' }
    if ([IO.File]::Exists($path)) { [IO.File]::Replace($partial, $path, $null) }
    else { [IO.File]::Move($partial, $path) }
    return $path
}

function Expand-VerifiedZip([string]$Archive, [string]$Folder, [string]$Member='') {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    New-SetupFolder $Folder
    $prefix = [IO.Path]::GetFullPath($Folder) + '\'
    $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
    try {
        $count = 0
        foreach ($entry in $zip.Entries) {
            if ($Member -and $entry.FullName -ne $Member) { continue }
            $out = [IO.Path]::GetFullPath([IO.Path]::Combine($Folder, $entry.FullName))
            if (-not $out.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw '壓縮檔路徑不符。' }
            if (-not $entry.Name) { continue }
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($out))
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $out, $true)
            if ((++$count) % 64 -eq 0) { Update-SetupView }
        }
    } finally { $zip.Dispose() }
}

function Get-Uv {
    $pin = $inputs.uv
    if (-not $PrivateTools) {
        $command = Get-Command 'uv.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($command -and (Get-Digest $command.Source) -eq $pin.executable_sha256) { return $command.Source }
    }
    $directory = Join-Path $ToolsRoot ('uv-' + $pin.version)
    $file = Join-Path $directory 'uv.exe'
    if (-not [IO.File]::Exists($file) -or (Get-Digest $file) -ne $pin.executable_sha256) {
        Show-SetupStep 2 '正在下載並驗證 Python 環境工具。'
        $zip = Get-Archive $pin ('uv-' + $pin.version + '.zip')
        Expand-VerifiedZip $zip $directory 'uv.exe'
    }
    if ((Get-Digest $file) -ne $pin.executable_sha256) { throw '環境工具驗證未通過，未執行。' }
    return $file
}

function Test-Python([string]$File, [switch]$Full) {
    if (-not [IO.File]::Exists($File)) { return $false }
    $arguments = @('-I','-B','-X','utf8',$probe)
    if ($needsSdk) { $arguments += '--sdk' }
    if ($Full) { $arguments += '--full' }
    return (Invoke-SetupChild $File $arguments 90 -ProbeOnly) -eq 0
}

function Find-BrowserPython {
    # Offline mode has no SDK dependencies. Avoid a download if a local
    # Python already works, and never trigger a Microsoft Store alias.
    if ($PrivateTools -or $needsSdk) { return '' }
    $paths = @(
        (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python313\python.exe')
        (Join-Path $env:ProgramFiles 'Python313\python.exe')
    )
    $paths += @(Get-Command python.exe -CommandType Application -All -ErrorAction SilentlyContinue |
        Where-Object { $_.Source -notmatch '\\WindowsApps\\' } | ForEach-Object { $_.Source })
    foreach ($file in ($paths | Select-Object -Unique)) {
        if (Test-Python $file) { return $file }
    }
    return ''
}

function Initialize-PrivatePython {
    $uv = Get-Uv
    # Keep the verified executable open read-only across all calls.
    $handle = [IO.File]::Open($uv, 'Open', 'Read', 'Read')
    try {
        if ((Get-Digest $uv) -ne $inputs.uv.executable_sha256) { throw '環境工具版本已變更。' }
        $env:UV_PYTHON_INSTALL_DIR = Join-Path $ToolsRoot 'py'
        $env:UV_CACHE_DIR = Join-Path $ToolsRoot 'cache'
        $env:UV_PYTHON_DOWNLOADS = 'automatic'
        $common = @('--no-config','--native-tls','--no-progress')
        Show-SetupStep 2 '正在準備工作台專用的 Python 3.13，不會修改系統 Python。'
        $basePython = Join-Path $env:UV_PYTHON_INSTALL_DIR ('cpython-' + $inputs.python + '-windows-x86_64-none\python.exe')
        $repairBase = @()
        if ([IO.Directory]::Exists((Split-Path -Parent $basePython)) -and
            (-not [IO.File]::Exists($basePython) -or -not [IO.File]::Exists((Join-Path (Split-Path -Parent $basePython) 'pythonw.exe')))) {
            $repairBase += '--reinstall'
        }
        Invoke-SetupChild $uv (@('python','install',$inputs.python,'--no-bin','--no-registry') + $repairBase + $common)
        $env:UV_PYTHON_DOWNLOADS = 'never'
        if (-not [IO.File]::Exists($basePython)) { throw 'Python 下載不完整，請重試。' }
        $python = Join-Path $managed 'Scripts\python.exe'
        $repair = @()
        if ([IO.Directory]::Exists((Join-Path $managed 'Lib\site-packages\kgisuperpy'))) {
            # A version-only install may otherwise keep a damaged SDK or its bridge.
            $repair += '--reinstall'
        }
        if (-not [IO.File]::Exists($python) -or -not [IO.File]::Exists((Join-Path $managed 'Scripts\pythonw.exe')) -or
            (Invoke-SetupChild $python @('-I','-B','-c','import sys') 15 -ProbeOnly) -ne 0) {
            Invoke-SetupChild $uv (@('venv',$managed,'--python',$basePython,'--allow-existing') + $common)
        }
        if ($needsSdk) {
            Show-SetupStep 3 '正在下載並驗證 SuperPy 2.1.4 與所需套件。'
            Invoke-SetupChild $uv (@('pip','install','--python',$python,'--require-hashes','--only-binary',':all:',
                '--default-index','https://pypi.org/simple','-r',$packageList) + $repair + $common)
            Invoke-SetupChild $uv (@('pip','check','--python',$python) + $common) 90
        }
        if (-not (Test-Python $python -Full)) { throw 'Python 元件無法載入，請確認網路與 Windows 記錄後重試。' }
        return $python
    } finally { $handle.Dispose() }
}

function Find-Dotnet([switch]$Build) {
    $candidates = @($privateDotnet)
    if (-not $PrivateTools) { $candidates = @((Join-Path $env:ProgramFiles 'dotnet'), $privateDotnet) }
    foreach ($dir in $candidates) {
        if (-not [IO.File]::Exists((Join-Path $dir 'dotnet.exe'))) { continue }
        $runtime = Get-ChildItem -LiteralPath (Join-Path $dir 'shared\Microsoft.WindowsDesktop.App') -Directory -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -match '^8\.0\.\d+$' -and [IO.File]::Exists((Join-Path $_.FullName 'System.Windows.Forms.dll')) }
        if (-not $runtime) { continue }
        if ($Build) {
            $sdk = Get-ChildItem -LiteralPath (Join-Path $dir 'sdk') -Directory -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -match '^(?:[89]|\d{2,})\.\d+\.\d+$' -and [IO.File]::Exists((Join-Path $_.FullName 'MSBuild.dll')) }
            if (-not $sdk) { continue }
        }
        if ($dir -eq $privateDotnet) {
            $complete = Join-Path $dir '.complete'
            if (-not [IO.File]::Exists($complete) -or [IO.File]::ReadAllText($complete) -ne $inputs.dotnet.sha512) { continue }
        }
        return $dir
    }
    return ''
}

function Set-DotnetRoot([string]$Path) {
    $env:DOTNET_ROOT = $env:DOTNET_ROOT_X64 = $Path
    $env:DOTNET_CLI_HOME = Join-Path $ToolsRoot 'cli'
    $packages = Join-Path $root '.runtime\nuget'
    $env:NUGET_PACKAGES = if (-not $PrivateTools -and [IO.Directory]::Exists($packages)) { $packages } else { Join-Path $ToolsRoot 'nuget' }
    $env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
    $env:DOTNET_SKIP_FIRST_TIME_EXPERIENCE = '1'
    $env:DOTNET_GENERATE_ASPNET_CERTIFICATE = 'false'
    $env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
}

function Build-Host {
    $dir = Find-Dotnet -Build
    if (-not $dir) {
        Show-SetupStep 4 '正在下載並驗證 Microsoft .NET 8 建置工具。'
        $archive = Get-Archive $inputs.dotnet ('sdk-' + $inputs.dotnet.version + '.zip')
        Show-SetupStep 4 '正在解開 .NET 建置工具。'
        Expand-VerifiedZip $archive $privateDotnet
        $dir = $privateDotnet
        [IO.File]::WriteAllText((Join-Path $dir '.complete'), $inputs.dotnet.sha512)
    }
    Set-DotnetRoot $dir
    $dotnet = Join-Path $dir 'dotnet.exe'
    $project = Join-Path $root 'desktop\SuperPyTerminal.csproj'
    Show-SetupStep 4 '正在取得 Microsoft WebView2 元件並核對套件版本。'
    Invoke-SetupChild $dotnet @('restore',$project,'--locked-mode','--source','https://api.nuget.org/v3/index.json','--nologo')
    Show-SetupStep 4 '正在將原始碼建置成 Windows 桌面程式。'
    Invoke-SetupChild $dotnet @('publish',$project,'--no-restore','-c','Release','-o',$hostDir,'--self-contained','false','--nologo','-p:UseSharedCompilation=false')
}

function Get-HostImageStamp {
    $digests = @()
    foreach ($name in 'SuperPowers.exe','SuperPowers.dll','SuperPowers.deps.json','SuperPowers.runtimeconfig.json',
        'Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll') {
        $path = Join-Path $hostDir $name
        if (-not [IO.File]::Exists($path)) { return '' }
        $digests += Get-Digest $path
    }
    return Get-Stamp ($digests -join '|')
}

function Initialize-WebView {
    if (-not $PrivateTools) {
        $env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER = $null
        $code = Invoke-SetupChild $program @('--check-runtime') 20 -ProbeOnly
        if ($code -eq 0) { return }
        if ($code -ne 3) { throw '桌面程式無法檢查顯示元件，請確認 .NET 與 Windows 執行權限。' }
    }
    $pin = $inputs.webview
    $env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER = $webview
    $exe = Join-Path $webview 'msedgewebview2.exe'
    if ([IO.File]::Exists($exe) -and (Invoke-SetupChild $program @('--check-runtime') 20 -ProbeOnly) -eq 0) { return }
    Show-SetupStep 5 '正在下載並驗證工作台專用的 Microsoft WebView2。'
    $archive = Get-Archive $pin ('webview-' + $pin.version + '.cab')
    Show-SetupStep 5 '正在準備顯示元件，不會變更系統瀏覽器。'
    $folder = Split-Path -Parent $webview
    New-SetupFolder $folder
    Invoke-SetupChild (Join-Path $env:SystemRoot 'System32\expand.exe') @($archive,'-F:*',$folder) 240
    if (-not [IO.File]::Exists($exe)) { throw 'WebView2 解壓縮不完整，請確認可用空間。' }
}

function Initialize-Workspace {
    if (-not [Environment]::Is64BitProcess -or [Environment]::OSVersion.Platform -ne 'Win32NT') {
        throw '請使用 64 位元 Windows 與內建的 Windows PowerShell。'
    }
    if (-not [IO.File]::Exists($probe) -or -not [IO.File]::Exists((Join-Path $root 'terminal\products.tsv'))) {
        throw '專案缺少必要檔案。請先完整解壓縮，再開啟啟動檔。'
    }
    $inputsFile = Join-Path $PSScriptRoot 'setup-inputs.json'
    $inputs = [IO.File]::ReadAllText($inputsFile) | ConvertFrom-Json
    if (-not $ToolsRoot) {
        $ToolsRoot = Join-Path $stateDir 'tools'
        if ($ToolsRoot.Length -gt 68) {
            $id = (Get-Stamp $root.ToLowerInvariant()).Substring(0,14)
            $ToolsRoot = Join-Path $env:LOCALAPPDATA ("SuperPowers\" + $id)
        }
    }
    $ToolsRoot = [IO.Path]::GetFullPath($ToolsRoot)
    $sdkPin = Get-Digest $packageList
    $managed = Join-Path $ToolsRoot ('v-' + $sdkPin.Substring(0,10))
    $privateDotnet = Join-Path $ToolsRoot ('net-' + $inputs.dotnet.version)
    $webview = Join-Path $ToolsRoot ('wv\Microsoft.WebView2.FixedVersionRuntime.' + $inputs.webview.version + '.x64')
    $readyPath = Join-Path $stateDir ("ready-$Mode.json")
    $stamp = Get-Stamp ($sdkPin + (Get-Digest $inputsFile) + (Get-Digest $probe) + $ToolsRoot + $Mode + $PrivateTools)
    $buildStamp = if ($desktop) { Get-HostStamp } else { '' }
    $state = $null
    if ([IO.File]::Exists($readyPath)) {
        try { $state = [IO.File]::ReadAllText($readyPath) | ConvertFrom-Json } catch { $state = $null }
    }
    $existing = Join-Path $root '.venv\Scripts\python.exe'
    $dedicated = Join-Path $managed 'Scripts\python.exe'
    $python = if ($state.managed) { $dedicated } elseif ($state.local) { Find-BrowserPython } else { $existing }
    $ready = $state -and $state.stamp -eq $stamp -and $state.build -eq $buildStamp
    if ($desktop) {
        $dir = Find-Dotnet
        if ($dir) { Set-DotnetRoot $dir }
        $env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER = if ($state.fixed) { $webview } else { $null }
        $imageStamp = Get-HostImageStamp
        $ready = $ready -and $dir -and $imageStamp -and $state.image -eq $imageStamp -and
            (Invoke-SetupChild $program @('--check-runtime') 20 -ProbeOnly) -eq 0
    }
    if ($ready -and (($state.local -and -not $needsSdk -and $python) -or (Test-Python $python))) {
        if ($NoUI) { Write-Host 'READY — local checks passed. No setup needed.' }
        return $python
    }

    Show-SetupStep 1 '正在確認 Windows 版本、專案檔案與可用環境。'
    New-SetupFolder $ToolsRoot
    $env:PYTHONDONTWRITEBYTECODE = '1'
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Show-SetupStep 2 '正在檢查既有的 Python 環境。'
    $python = $null
    $choices = if ($PrivateTools) { @($dedicated) } else { @($existing, $dedicated) }
    foreach ($candidate in $choices) {
        if (-not (Test-Python $candidate)) { continue }
        if ($needsSdk) { Show-SetupStep 3 '正在驗證已安裝的 SuperPy 與相依套件。' }
        if (Test-Python $candidate -Full) { $python = $candidate; break }
    }
    if (-not $python) { $python = Find-BrowserPython }
    if (-not $python) { $python = Initialize-PrivatePython }
    if ($desktop) {
        Show-SetupStep 4 '正在核對桌面程式與 .NET 執行環境。'
        if (-not $dir -or -not $imageStamp -or $state.build -ne $buildStamp -or $state.image -ne $imageStamp) {
            Build-Host
            $imageStamp = Get-HostImageStamp
        }
        Show-SetupStep 5 '正在檢查 WebView2 能否載入。'
        Initialize-WebView
    }
    Show-SetupStep $script:stages.Count '正在確認本機環境，完成後即可使用。'
    if ($desktop) {
        if (-not $imageStamp -or (Invoke-SetupChild $program @('--check-runtime') 20 -ProbeOnly) -ne 0) {
            throw 'Windows 顯示元件無法載入。請檢查 .NET 和 WebView2 的執行權限。'
        }
    }
    $ready = [ordered]@{stamp=$stamp; build=$buildStamp; image=$imageStamp; managed=($python -eq $dedicated);
        local=($python -ne $dedicated -and $python -ne $existing); fixed=[bool]$env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER}
    [IO.File]::WriteAllText($readyPath, ($ready | ConvertTo-Json -Compress))
    return $python
}

function Start-Workspace([string]$Python) {
    if ($PrepareOnly) { return }
    if ($Mode -eq 'Desktop') {
        $pythonw = Join-Path (Split-Path -Parent $Python) 'pythonw.exe'
        Start-Process -FilePath $pythonw -WorkingDirectory $root -ArgumentList '-B -E -s -m terminal.desktop' -WindowStyle Hidden
        return
    }
    $arguments = @('-B','-E','-s','-m','terminal')
    if ($Mode -eq 'Service') { $arguments += @('--no-browser','--port','0') }
    if ($Mode -eq 'Quotes') { $arguments += @('--source','superpy-readonly','--port','0') }
    Push-Location -LiteralPath $root
    try { & $Python @arguments; if ($LASTEXITCODE) { throw '本機服務已停止，請確認終端機訊息。' } }
    finally { Pop-Location }
}

do {
    $script:stopRequested = $script:retry = $false
    $script:step = 0
    $code = 0
    try {
        New-SetupFolder $stateDir
        $lock = Enter-SetupLock (Join-Path $stateDir 'prepare.lock')
        try { $runtimePython = Initialize-Workspace }
        finally { $lock.Dispose() }
        Close-SetupView -Completed
        Start-Workspace $runtimePython
    } catch [OperationCanceledException] {
        $code = 2
    } catch {
        $code = 1
        $reason = $_.Exception.Message
        if ($NoUI) { Write-Host ("Step " + $script:step + " line " + $_.InvocationInfo.ScriptLineNumber) }
        elseif ($_.Exception -isnot [Management.Automation.RuntimeException] -or $reason.Length -gt 90) {
            $reason = '請確認已完整解壓縮，目錄可寫入，且 Windows 允許執行所需元件。'
        }
        try { Show-SetupFailure $reason }
        catch { if (-not $NoUI) { [void](New-Object -ComObject WScript.Shell).Popup($reason,0,'Super Powers',16) } }
    } finally {
        Close-SetupView
    }
} while ($script:retry)
exit $code
