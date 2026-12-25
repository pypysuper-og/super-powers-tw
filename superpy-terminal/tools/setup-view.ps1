# Windows PowerShell 5.1, available before Python or the .NET SDK.
$script:window = $null
$script:stopRequested = $false
$script:keepOpen = $false
$script:retry = $false
$script:step = 0
$script:stages = @('檢查電腦與專案目錄', '準備 Python 3.13')
if ($needsSdk) { $script:stages += '準備 SuperPy 與相依套件' }
if ($desktop) { $script:stages += '建置 Windows 工作台', '檢查 WebView2 顯示元件' }
$script:stages += '啟動前檢查'

function Set-SetupMotion([bool]$Working) {
    $w = $script:window
    $animate = $Working -and $w.WindowState -ne 'Minimized' -and
        [Windows.SystemParameters]::ClientAreaAnimation -and -not [Windows.SystemParameters]::HighContrast
    $sweep = $w.FindName('Sweep')
    if ($animate -eq ($sweep.Visibility -eq 'Visible')) { return }
    # The WPF clock runs independently of download progress and the elapsed-time label.
    $motion = $null
    if ($animate) {
        $motion = [Windows.Media.Animation.DoubleAnimation]::new()
        $motion.From = 0
        $motion.To = 1
        $motion.Duration = [Windows.Duration]::new([TimeSpan]::FromMilliseconds(1160))
        $motion.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
        [Windows.Media.Animation.Timeline]::SetDesiredFrameRate($motion, 30)
    }
    $sweep.OpacityMask.RelativeTransform.BeginAnimation([Windows.Media.TranslateTransform]::XProperty, $motion)
    $sweep.Visibility = if ($animate) { 'Visible' } else { 'Collapsed' }
    $w.FindName('Parked').Visibility = if ($animate) { 'Collapsed' } else { 'Visible' }
}

function Update-SetupView {
    if ($script:window) {
        Set-SetupMotion ($script:timer -and $script:timer.IsRunning -and -not $script:stopRequested)
        if ($script:timer -and $script:timer.IsRunning) {
            $seconds = [int][Math]::Floor($script:timer.Elapsed.TotalSeconds)
            if ($seconds -ge 1 -and $seconds -ne $script:lastShown) {
                $script:lastShown = $seconds
                $script:lines[$script:step - 1][1].Text = '處理中   {0:00}:{1:00}' -f [Math]::Floor($seconds / 60), ($seconds % 60)
            }
        }
        $script:window.Dispatcher.Invoke([Action]{}, [Windows.Threading.DispatcherPriority]::Background)
    }
    if ($script:stopRequested) { throw [OperationCanceledException]::new('已取消，原有帳本與設定不受影響。') }
}

function Open-SetupView {
    if ($NoUI -or $script:window) { return }
    Add-Type -AssemblyName PresentationFramework
    $view = [Windows.Markup.XamlReader]::Parse([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Setup.xaml')))
    $script:window = $view
    $view.Icon = [Windows.Media.Imaging.BitmapFrame]::Create([uri](Join-Path $root 'desktop\SuperPowers.ico'))
    $mark = [xml][IO.File]::ReadAllText((Join-Path $root 'terminal\web\mark.svg'))
    $view.FindName('Mark').Data = [Windows.Media.Geometry]::Parse(($mark.svg.path.d -join ' '))
    $themeFile = Join-Path $root '.runtime\workspaces-v3.sqlite3.theme'
    if ($env:TERMINAL_WORKSPACE_DB) { $themeFile = $env:TERMINAL_WORKSPACE_DB + '.theme' }
    if ([IO.File]::Exists($themeFile) -and [IO.File]::ReadAllText($themeFile).Trim() -eq 'light') {
        $light = @{Surface='#F8FAFC'; Band='#E6EBF1'; Ink='#121925'; Muted='#47576B'; Accent='#D82B1D'; Bright='#B72115'; OnAccent='#FFFFFF'; Stopped='#875008'}
        foreach ($k in $light.Keys) { $view.Resources[$k] = [Windows.Media.BrushConverter]::new().ConvertFromString($light[$k]) }
    }
    $script:lines = @()
    $container = $view.FindName('Stages')
    foreach ($label in $script:stages) {
        $line = [Windows.Controls.Grid]::new()
        $line.Height = 168 / $script:stages.Count
        $name = [Windows.Controls.TextBlock]::new()
        $name.VerticalAlignment = 'Center'
        $name.Text = ('{0:00}    {1}' -f (1 + $script:lines.Count), $label)
        $state = [Windows.Controls.TextBlock]::new()
        $state.VerticalAlignment = 'Center'
        $state.HorizontalAlignment = 'Right'
        $state.FontSize = 13
        [void]$line.Children.Add($name)
        [void]$line.Children.Add($state)
        [void]$container.Children.Add($line)
        $script:lines += ,@($name, $state)
    }
    $view.FindName('Min').Add_Click({ $script:window.WindowState = 'Minimized' })
    $cancel = {
        $script:stopRequested = $true
        if ($script:keepOpen) { $script:keepOpen = $false }
    }
    $view.FindName('Cancel').Add_Click($cancel)
    $view.FindName('Dismiss').Add_Click($cancel)
    $view.Add_Closing({
        param($sender, $eventArgs)
        if ($script:window) {
            $eventArgs.Cancel = $true
            $script:stopRequested = $true
            $script:keepOpen = $false
        }
    })
    $view.FindName('Retry').Add_Click({ $script:retry = $true; $script:keepOpen = $false })
    $view.Show()
}

function Show-SetupStep([int]$Number, [string]$Message) {
    $startTimer = $Number -ne $script:step
    $script:step = $Number
    $script:detail = $Message
    if ($NoUI) { Write-Host "[$Number/$($script:stages.Count)] $Message"; return }
    Open-SetupView
    if ($startTimer -or -not $script:timer) {
        $script:timer = [Diagnostics.Stopwatch]::StartNew()
    }
    $script:lastShown = -1
    $w = $script:window
    $count = $script:stages.Count
    $w.FindName('Counter').Text = "$Number / $count"
    $w.FindName('Meter').Width = 498 * ($Number - 1) / $count
    $w.FindName('Detail').Text = $Message
    for ($i = 0; $i -lt $count; $i++) {
        $row = $script:lines[$i]
        $row[0].Foreground = if ($i + 1 -eq $Number) { $w.Resources['Ink'] } else { $w.Resources['Muted'] }
        $row[0].FontWeight = if ($i + 1 -eq $Number) { 'Bold' } else { 'Normal' }
        $row[1].Foreground = if ($i + 1 -eq $Number) { $w.Resources['Bright'] } else { $w.Resources['Muted'] }
        $row[1].Text = if ($i + 1 -lt $Number) { '✓  完成' } elseif ($i + 1 -eq $Number) { '處理中' } else { '待處理' }
    }
    Update-SetupView
}

function Show-SetupFailure([string]$Message) {
    if ($NoUI) { [Console]::Error.WriteLine($Message); return }
    if (-not $script:window) { Show-SetupStep 1 '正在檢查啟動條件。' }
    if ($script:timer) { $script:timer.Stop() }
    $w = $script:window
    $w.FindName('Heading').Text = '準備尚未完成'
    Set-SetupMotion $false
    $stopped = $w.Resources['Stopped']
    $w.FindName('Heading').Foreground = $stopped
    $w.FindName('Parked').Background = $stopped
    $w.FindName('Summary').Text = '已完成的步驟會保留。請排除下方問題後重試。'
    $script:lines[$script:step - 1][1].Text = '未完成'
    $script:lines[$script:step - 1][1].Foreground = $stopped
    $w.FindName('Detail').Text = $Message
    $w.FindName('Detail').Foreground = $w.Resources['Ink']
    $w.FindName('Cancel').Content = '關閉'
    $w.FindName('Retry').Visibility = 'Visible'
    $w.WindowState = 'Normal'
    $script:keepOpen = $true
    while ($script:keepOpen) {
        $w.Dispatcher.Invoke([Action]{}, [Windows.Threading.DispatcherPriority]::Background)
        [Threading.Thread]::Sleep(45)
    }
}

function Close-SetupView([switch]$Completed) {
    if (-not $script:window) { return }
    if ($script:timer) { $script:timer.Stop() }
    Set-SetupMotion $false
    $w = $script:window
    if ($Completed) {
        $w.FindName('Meter').Width = 498
        $w.FindName('Heading').Text = '環境已就緒'
        $w.FindName('Detail').Text = if ($PrepareOnly) { '已通過啟動前檢查。' } else { '正在開啟 Super Powers…' }
        $script:lines[-1][1].Text = '✓  完成'
        Update-SetupView
    }
    $script:window = $null
    $w.Close()
}
