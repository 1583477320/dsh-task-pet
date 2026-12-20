# dsh-task-pet — 桌面上的提醒卡片（无边框、置顶、不抢焦点）
# host 半边在每轮结束时写 payload.json，再用 -File 拉起本脚本。
# 注意：本文件必须保存为 UTF-8 with BOM，Windows PowerShell 5.1 才能正确解析中文。
param(
  [string]$PayloadPath = "$env:TEMP\dsh-task-pet\payload.json"
)

Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Windows.Forms

$ErrorActionPreference = 'Stop'
$logFile = "$env:TEMP\dsh-task-pet\window.log"
$statusFile = Join-Path (Split-Path -Parent $PayloadPath) 'status.json'

# 前台窗口探测：DSH 切到前面时，桌面这张让位给窗口里那张
if (-not ("FgWindow" -as [type])) {
  Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class FgWindow {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int n);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@
}

function Write-Log([string]$message) {
  try {
    "$(Get-Date -Format o) $message" | Out-File -FilePath $logFile -Append -Encoding UTF8
  } catch {
    # 日志写不进去也不影响弹窗
  }
}

function Get-ForegroundTitle {
  try {
    $hwnd = [FgWindow]::GetForegroundWindow()
    $sb = New-Object System.Text.StringBuilder 512
    [void][FgWindow]::GetWindowText($hwnd, $sb, 512)
    return $sb.ToString()
  } catch {
    return ''
  }
}

function Get-ForegroundProcessName {
  try {
    $hwnd = [FgWindow]::GetForegroundWindow()
    $procId = 0
    [void][FgWindow]::GetWindowThreadProcessId($hwnd, [ref]$procId)
    $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
    if ($proc) { return $proc.ProcessName } else { return '' }
  } catch {
    return ''
  }
}

# 标题或进程名任一命中就算 DSH 到了前台。
# 桌面版两个都命中；浏览器里开的 DSH 标题是「xxx - DeepSeek …  Edge」，
# 靠不住，那种情况由页面自己发信号（见 index.js 的 /hide 端口）。
function Test-DshForeground {
  if ((Get-ForegroundTitle) -like '*DeepSeek Harness*') { return $true }
  if ((Get-ForegroundProcessName) -like 'DeepSeek Harness*') { return $true }
  return $false
}

function Bring-DshToFront {
  $targets = @()
  try {
    $targets = Get-Process -ErrorAction SilentlyContinue |
      Where-Object { $_.MainWindowHandle -ne 0 -and ($_.ProcessName -like 'DeepSeek Harness*' -or $_.MainWindowTitle -like '*DeepSeek Harness*') }
  } catch {
    $targets = @()
  }
  foreach ($target in $targets) {
    try {
      if ([FgWindow]::IsIconic($target.MainWindowHandle)) {
        [void][FgWindow]::ShowWindow($target.MainWindowHandle, 9)
      }
      [void][FgWindow]::SetForegroundWindow($target.MainWindowHandle)
    } catch {
      # 换下一个候选
    }
  }
}

# ---- 数据 ---------------------------------------------------------------
$raw = [IO.File]::ReadAllText($PayloadPath, [Text.Encoding]::UTF8)
$data = $raw | ConvertFrom-Json

$sessionKey = [string]$data.sessionId
$endedKey = [string]$data.endedAt

function Write-Status {
  param([bool]$Shown)
  try {
    $flag = if ($Shown) { 'true' } else { 'false' }
    $json = '{"sessionId":' + ($sessionKey | ConvertTo-Json -Compress) + ',"endedAt":' + $endedKey + ',"shown":' + $flag + '}'
    [IO.File]::WriteAllText($statusFile, $json, (New-Object System.Text.UTF8Encoding($false)))
  } catch {
    # 状态写不进去不影响提示卡本身
  }
}

Write-Log "start payload=[$PayloadPath]"
$startTitle = Get-ForegroundTitle
Write-Log "fg=[$startTitle]"
if (Test-DshForeground) {
  Write-Status $false
  Write-Log 'dsh already in front, skip desktop card'
  exit 0
}

$mode = if ($data.mode -in @('success', 'fail', 'aborted')) { $data.mode } else { 'success' }
$title = [string]$data.title
$body = [string]$data.body
$meta = [string]$data.meta
$petPath = [string]$data.pet

$badgeText = switch ($mode) {
  'fail' { '任务出错' }
  'aborted' { '已中止' }
  default { '任务完成' }
}
$accent = switch ($mode) {
  'fail' { '#FF9F7A' }
  'aborted' { '#FFC85A' }
  default { '#4D6BFE' }
}
$accentSoft = switch ($mode) {
  'fail' { '#FFE4D6' }
  'aborted' { '#FFF2C9' }
  default { '#E6EAFF' }
}
$dotMark = switch ($mode) {
  'fail' { '!' }
  'aborted' { '·' }
  default { '✓' }
}

$esc = {
  param($s)
  [System.Security.SecurityElement]::Escape([string]$s)
}

# ---- XAML ---------------------------------------------------------------
$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Width="372" Height="420"
        WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        Topmost="True" ShowInTaskbar="False" ResizeMode="NoResize" ShowActivated="False"
        WindowStartupLocation="Manual" UseLayoutRounding="True"
        FontFamily="Microsoft YaHei UI">
  <Grid>
    <Border Width="348" Height="252" CornerRadius="26"
            BorderThickness="2.5" BorderBrush="#3B2E28"
            HorizontalAlignment="Left" VerticalAlignment="Bottom" Margin="10,0,0,6">
      <Border.Background>
        <LinearGradientBrush StartPoint="0,0" EndPoint="0.6,1">
          <GradientStop Color="#FFFDF8" Offset="0"/>
          <GradientStop Color="#FFF7E9" Offset="0.6"/>
          <GradientStop Color="#FFEFDB" Offset="1"/>
        </LinearGradientBrush>
      </Border.Background>
      <Grid Margin="18,16,18,15">
        <Grid.RowDefinitions>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="*"/>
        </Grid.RowDefinitions>

        <!-- 徽章 + 关闭 -->
        <Grid Grid.Row="0">
          <Border HorizontalAlignment="Left" CornerRadius="99" Background="$accentSoft"
                  BorderThickness="2" BorderBrush="#3B2E28" Padding="6,3,11,3">
            <StackPanel Orientation="Horizontal">
              <Border Width="15" Height="15" CornerRadius="99" Background="$accent"
                      BorderThickness="1.5" BorderBrush="#3B2E28" Margin="0,0,6,0">
                <TextBlock Text="$dotMark" FontSize="9" Foreground="White"
                           HorizontalAlignment="Center" VerticalAlignment="Center"/>
              </Border>
              <TextBlock Text="$badgeText" FontSize="11" FontWeight="Bold" Foreground="#3B2E28"
                         VerticalAlignment="Center"/>
            </StackPanel>
          </Border>

          <Border x:Name="CloseBtn" HorizontalAlignment="Right" VerticalAlignment="Center"
                  Width="26" Height="26" CornerRadius="13" Background="Transparent" Cursor="Hand">
            <TextBlock Text="✕" FontSize="11" Foreground="#A38E80"
                       HorizontalAlignment="Center" VerticalAlignment="Center"/>
          </Border>
        </Grid>

        <TextBlock Grid.Row="1" Text="$($esc.Invoke($title))"
                   FontSize="18" FontWeight="Bold" Foreground="#3B2E28"
                   TextWrapping="Wrap" Margin="0,10,0,0" MaxHeight="52"/>

        <TextBlock Grid.Row="2" Text="$($esc.Invoke($body))"
                   FontSize="12.5" Foreground="#6B574C" TextWrapping="Wrap"
                   Margin="0,6,0,0" MaxHeight="56"/>

        <TextBlock Grid.Row="3" Text="$($esc.Invoke($meta))"
                   FontSize="11" Foreground="#A38E80" Margin="0,8,0,0"/>

        <!-- 两个按钮，和窗口里那张一样 -->
        <Grid Grid.Row="4" VerticalAlignment="Bottom" Margin="0,12,0,0">
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*"/>
            <ColumnDefinition Width="Auto"/>
          </Grid.ColumnDefinitions>

          <Border x:Name="PrimaryBtn" Grid.Column="0" Height="38" CornerRadius="12"
                  Background="#3B2E28" Cursor="Hand">
            <TextBlock Text="打开会话" FontSize="12.5" FontWeight="Bold" Foreground="#FFF8EC"
                       HorizontalAlignment="Center" VerticalAlignment="Center"/>
          </Border>

          <Border x:Name="GhostBtn" Grid.Column="1" Height="38" CornerRadius="12"
                  BorderThickness="2" BorderBrush="#CBBBA9" Background="#FFFFFF"
                  Margin="8,0,0,0" Padding="14,0" Cursor="Hand">
            <TextBlock Text="知道了" FontSize="12.5" Foreground="#6B574C"
                       HorizontalAlignment="Center" VerticalAlignment="Center"/>
          </Border>
        </Grid>
      </Grid>
    </Border>

    <Image x:Name="PetImage" Width="132" Height="162" Stretch="Uniform"
           HorizontalAlignment="Left" VerticalAlignment="Bottom" Margin="18,0,0,234"
           Cursor="Hand" RenderOptions.BitmapScalingMode="HighQuality">
      <Image.RenderTransform>
        <ScaleTransform x:Name="PetScale" CenterX="66" CenterY="162" ScaleX="1" ScaleY="1"/>
      </Image.RenderTransform>
    </Image>

    <Canvas x:Name="FxLayer" Width="372" Height="420"
            HorizontalAlignment="Left" VerticalAlignment="Top" IsHitTestVisible="False"/>
  </Grid>
</Window>
"@

# ---- 窗口 ---------------------------------------------------------------
$reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
$window = [Windows.Markup.XamlReader]::Load($reader)

$pet = $window.FindName('PetImage')
$petScale = $window.FindName('PetScale')
$fx = $window.FindName('FxLayer')
if ($petPath -and (Test-Path -LiteralPath $petPath)) {
  $pet.Source = New-Object System.Windows.Media.Imaging.BitmapImage ([Uri]$petPath)
}

$area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$window.Left = $area.Right - $window.Width - 24
$window.Top = $area.Bottom - $window.Height - 18
Write-Log "window at $($window.Left),$($window.Top)"

# ---- 交互 ---------------------------------------------------------------

# 只有按钮和桌宠响应；点卡片空白处什么都不做（和窗口里那张一致）
$window.Add_Loaded({
  Write-Status $true
  $fade = New-Object System.Windows.Media.Animation.DoubleAnimation 0, 1, ([TimeSpan]::FromMilliseconds(220))
  $window.BeginAnimation([System.Windows.Window]::OpacityProperty, $fade)

  # 15 秒后自己收
  $script:timer = New-Object System.Windows.Threading.DispatcherTimer
  $script:timer.Interval = [TimeSpan]::FromSeconds(15)
  $script:timer.Add_Tick({
    $script:timer.Stop()
    $out = New-Object System.Windows.Media.Animation.DoubleAnimation 1, 0, ([TimeSpan]::FromMilliseconds(260))
    $out.Add_Completed({ $window.Close() })
    $window.BeginAnimation([System.Windows.Window]::OpacityProperty, $out)
  })
  $script:timer.Start()

  # DSH 一到前台就让位
  $script:watch = New-Object System.Windows.Threading.DispatcherTimer
  $script:watch.Interval = [TimeSpan]::FromMilliseconds(400)
  $script:watch.Add_Tick({
    if (Test-DshForeground) {
      $script:watch.Stop()
      $script:timer.Stop()
      Write-Log 'dsh focused, closing'
      $window.Close()
    }
  })
  $script:watch.Start()
})

# 关闭 / 知道了
$close = { $window.Close() }
$window.FindName('CloseBtn').Add_MouseLeftButtonUp($close)
$window.FindName('GhostBtn').Add_MouseLeftButtonUp($close)

# 打开会话：把 DSH 提到前面，然后立刻收起卡片（不用再手动关）
$window.FindName('PrimaryBtn').Add_MouseLeftButtonUp({
  Bring-DshToFront
  Write-Log 'open-session clicked, closing'
  $window.Close()
})

# 悬停反馈
$window.FindName('CloseBtn').Add_MouseEnter({ $this.Background = New-Object System.Windows.Media.SolidColorBrush ([System.Windows.Media.ColorConverter]::ConvertFromString('#FFF1DD')) })
$window.FindName('CloseBtn').Add_MouseLeave({ $this.Background = [System.Windows.Media.Brushes]::Transparent })
$window.FindName('GhostBtn').Add_MouseEnter({ $this.BorderBrush = New-Object System.Windows.Media.SolidColorBrush ([System.Windows.Media.ColorConverter]::ConvertFromString('#8A7565')) })
$window.FindName('GhostBtn').Add_MouseLeave({ $this.BorderBrush = New-Object System.Windows.Media.SolidColorBrush ([System.Windows.Media.ColorConverter]::ConvertFromString('#CBBBA9')) })
$window.FindName('PrimaryBtn').Add_MouseEnter({ $this.Opacity = 0.9 })
$window.FindName('PrimaryBtn').Add_MouseLeave({ $this.Opacity = 1 })

# 点桌宠：压一下 + 冒爱心
$pet.Add_MouseLeftButtonUp({
  $squish = New-Object System.Windows.Media.Animation.DoubleAnimation 1, 0.88, ([TimeSpan]::FromMilliseconds(90))
  $squish.AutoReverse = $true
  $petScale.BeginAnimation([System.Windows.Media.ScaleTransform]::ScaleYProperty, $squish)

  for ($i = 0; $i -lt 5; $i++) {
    $heart = New-Object System.Windows.Controls.TextBlock
    $heart.Text = '♥'
    $heart.FontSize = 14
    $heart.Foreground = New-Object System.Windows.Media.SolidColorBrush ([System.Windows.Media.ColorConverter]::ConvertFromString($(if ($i % 2) { '#FF7A9C' } else { '#FF9F7A' })))
    [System.Windows.Controls.Canvas]::SetLeft($heart, 60 + (Get-Random -Minimum -18 -Maximum 18))
    [System.Windows.Controls.Canvas]::SetTop($heart, 250)
    $fx.Children.Add($heart) | Out-Null

    $dy = New-Object System.Windows.Media.Animation.DoubleAnimation 0, -46, ([TimeSpan]::FromMilliseconds(900))
    $dy.EasingFunction = New-Object System.Windows.Media.Animation.QuadraticEase
    $fade = New-Object System.Windows.Media.Animation.DoubleAnimation 1, 0, ([TimeSpan]::FromMilliseconds(900))
    $heart.BeginAnimation([System.Windows.Controls.Canvas]::TopProperty, $dy)
    $heart.BeginAnimation([System.Windows.UIElement]::OpacityProperty, $fade)
  }
})

$window.Add_Closed({ Write-Log 'closed' })

try {
  [void]$window.ShowDialog()
  Write-Log 'done'
} catch {
  Write-Log "error: $($_.Exception.Message)"
}
