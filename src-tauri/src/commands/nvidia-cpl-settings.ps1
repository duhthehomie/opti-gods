$ErrorActionPreference = 'Stop'
# The app kills this script at 40 s without any message. Every wait below stops
# 31 s after this line, so a slow run fails with its own diagnostic instead.
$script:runStart = [DateTime]::UtcNow
$script:cplStep = 'starting'
# Point and Rect live in WindowsBase. PowerShell does not reliably load that
# dependency merely because UIAutomationClient/UIAutomationTypes are loaded.
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName Accessibility
# Windows PowerShell's managed UIA client does not expose the legacy pattern
# class. Use supported MSAA COM APIs. Patternless Static navigation has a
# separate exact-element input fallback; never use hardcoded coordinates.
if (-not ('OptiGods.CplMsaa' -as [type])) {
  Add-Type -ReferencedAssemblies ([Accessibility.IAccessible].Assembly.Location) -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Accessibility;
namespace OptiGods {
  public sealed class CplMsaaInfo {
    public string Name, Value;
    public int Role, State, Left, Top, Width, Height;
  }
  public sealed class CplMsaaControl {
    private readonly IAccessible accessible;
    private readonly object child;
    public CplMsaaControl(IAccessible a, object c) { accessible = a; child = c; }
    public CplMsaaInfo Current {
      get {
        int left, top, width, height;
        accessible.accLocation(out left, out top, out width, out height, child);
        string value = null;
        try { value = accessible.get_accValue(child); } catch (COMException) {}
        return new CplMsaaInfo {
          Name = accessible.get_accName(child), Value = value,
          Role = Convert.ToInt32(accessible.get_accRole(child)),
          State = Convert.ToInt32(accessible.get_accState(child)),
          Left = left, Top = top, Width = width, Height = height
        };
      }
    }
    public void Select(int flags) { accessible.accSelect(flags, child); }
    public void DoDefaultAction() { accessible.accDoDefaultAction(child); }
  }
  public static class CplMsaa {
    [StructLayout(LayoutKind.Sequential)]
    private struct Point { public int X, Y; }
    [DllImport("oleacc.dll")]
    private static extern int AccessibleObjectFromPoint(Point point,
      [MarshalAs(UnmanagedType.Interface)] out IAccessible accessible,
      [MarshalAs(UnmanagedType.Struct)] out object child);
    public static CplMsaaControl FromPoint(int x, int y) {
      IAccessible accessible;
      object child;
      int hr = AccessibleObjectFromPoint(new Point { X = x, Y = y }, out accessible, out child);
      if (hr < 0 || accessible == null) return null;
      return new CplMsaaControl(accessible, child);
    }
  }
  public static class CplInput {
    [StructLayout(LayoutKind.Sequential)]
    private struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MouseInput {
      public int X, Y;
      public uint Data, Flags, Time;
      public UIntPtr Extra;
    }
    [StructLayout(LayoutKind.Explicit)]
    private struct InputData { [FieldOffset(0)] public MouseInput Mouse; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Input { public uint Type; public InputData Data; }
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] private static extern bool IsChild(IntPtr parent, IntPtr child);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint count, Input[] inputs, int size);
    public static void Focus(IntPtr window) {
      if (window == IntPtr.Zero) throw new InvalidOperationException("NVIDIA window handle is missing.");
      if (IsIconic(window)) ShowWindow(window, 9);
      if (!SetForegroundWindow(window) && GetForegroundWindow() != window)
        throw new InvalidOperationException("Windows did not allow NVIDIA Control Panel to become foreground.");
    }
    public static void Click(IntPtr window, IntPtr expectedControl, int x, int y) {
      var point = new Point { X = x, Y = y };
      IntPtr hit = WindowFromPoint(point);
      uint owner, hitOwner;
      GetWindowThreadProcessId(window, out owner);
      GetWindowThreadProcessId(hit, out hitOwner);
      if (owner == 0 || hitOwner != owner || GetAncestor(hit, 2) != window ||
          GetForegroundWindow() != window ||
          (expectedControl != IntPtr.Zero && hit != expectedControl && !IsChild(expectedControl, hit)))
        throw new InvalidOperationException("NVIDIA navigation target is covered or its window identity changed; no click was sent.");
      Point previous;
      bool havePrevious = GetCursorPos(out previous);
      if (!SetCursorPos(x, y)) throw new InvalidOperationException("Windows refused the verified NVIDIA target position.");
      try {
        // Recheck after moving the pointer; do not act on a popup/overlay.
        Point ready;
        if (!GetCursorPos(out ready) || ready.X != x || ready.Y != y ||
            WindowFromPoint(point) != hit || GetForegroundWindow() != window)
          throw new InvalidOperationException("NVIDIA navigation target changed before input; no click was sent.");
        var inputs = new[] {
          new Input { Type = 0, Data = new InputData { Mouse = new MouseInput { Flags = 2 } } },
          new Input { Type = 0, Data = new InputData { Mouse = new MouseInput { Flags = 4 } } }
        };
        uint sent = SendInput(2, inputs, Marshal.SizeOf(typeof(Input)));
        if (sent != 2) {
          if (sent == 1) SendInput(1, new[] { inputs[1] }, Marshal.SizeOf(typeof(Input)));
          throw new InvalidOperationException("Windows refused complete NVIDIA navigation input.");
        }
        System.Threading.Thread.Sleep(75);
      } finally {
        Point current;
        if (havePrevious && GetCursorPos(out current) && current.X == x && current.Y == y)
          SetCursorPos(previous.X, previous.Y);
      }
    }
    public static int InputSize { get { return Marshal.SizeOf(typeof(Input)); } }
  }
  public sealed class CplSliderState {
    public int Minimum, Maximum, Value;
  }
  public static class CplTrackbar {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr window, System.Text.StringBuilder name, int capacity);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] private static extern IntPtr GetParent(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wparam,
      IntPtr lparam, uint flags, uint timeout, out UIntPtr result);
    private static void Validate(IntPtr window, IntPtr slider) {
      uint owner, sliderOwner;
      GetWindowThreadProcessId(window, out owner);
      GetWindowThreadProcessId(slider, out sliderOwner);
      var name = new System.Text.StringBuilder(128);
      GetClassName(slider, name, name.Capacity);
      if (window == IntPtr.Zero || slider == IntPtr.Zero || owner == 0 ||
          sliderOwner != owner || GetAncestor(slider, 2) != window ||
          !String.Equals(name.ToString(), "msctls_trackbar32", StringComparison.OrdinalIgnoreCase))
        throw new InvalidOperationException("Preview slider is not a verified native NVIDIA trackbar.");
    }
    private static int Message(IntPtr window, uint message, IntPtr wparam, IntPtr lparam) {
      UIntPtr result;
      if (SendMessageTimeout(window, message, wparam, lparam, 3, 2000, out result) == IntPtr.Zero)
        throw new InvalidOperationException("NVIDIA preview slider did not respond within two seconds.");
      return unchecked((int)result.ToUInt64());
    }
    public static CplSliderState Read(IntPtr window, IntPtr slider) {
      Validate(window, slider);
      var state = new CplSliderState {
        Minimum = Message(slider, 0x0401, IntPtr.Zero, IntPtr.Zero),
        Maximum = Message(slider, 0x0402, IntPtr.Zero, IntPtr.Zero),
        Value = Message(slider, 0x0400, IntPtr.Zero, IntPtr.Zero)
      };
      if (state.Minimum >= state.Maximum || state.Value < state.Minimum || state.Value > state.Maximum)
        throw new InvalidOperationException("NVIDIA preview slider range/readback is invalid.");
      return state;
    }
    public static void SetMinimum(IntPtr window, IntPtr slider) {
      var state = Read(window, slider);
      if (!IsWindowEnabled(slider)) throw new InvalidOperationException("Select Use my preference emphasizing before setting the preview slider.");
      if (state.Minimum < 0 || state.Maximum > 65535)
        throw new InvalidOperationException("NVIDIA preview slider range cannot be notified safely.");
      IntPtr parent = GetParent(slider);
      if (parent == IntPtr.Zero || GetAncestor(parent, 2) != window)
        throw new InvalidOperationException("NVIDIA preview slider parent identity changed.");
      Message(slider, 0x0405, new IntPtr(1), new IntPtr(state.Minimum)); // TBM_SETPOS, redraw
      uint scroll = (GetWindowLong(slider, -16) & 2) != 0 ? 0x0115u : 0x0114u;
      // Notify the owning page just as a drag does; moving the thumb alone
      // would not prove that NVIDIA's saved setting changed.
      foreach (int code in new[] { 5, 4, 8 })
        Message(parent, scroll, new IntPtr((state.Minimum << 16) | code), slider);
      if (Read(window, slider).Value != state.Minimum)
        throw new InvalidOperationException("NVIDIA preview slider did not reach Performance.");
    }
  }
}
'@
}
$gpu = $env:OPTI_GPU_NAME
if ([string]::IsNullOrWhiteSpace($gpu)) { throw 'No explicit NVIDIA GPU was supplied.' }
$gpu = ($gpu.Trim() -replace '\s+', ' ')
if ($gpu -notmatch '^NVIDIA\s') { $gpu = "NVIDIA $gpu" }
$scope = [System.Windows.Automation.TreeScope]::Descendants
$all = [System.Windows.Automation.Condition]::TrueCondition
$root = $null

function Normalize-Name($name) {
  (($name -replace '&', '' -replace '[\u200E\u200F]', '' -replace '\s+', ' ').Trim())
}
function Get-Legacy($element) {
  # Resolve only the accessible child at this element's bounds. Reject an
  # overlay, parent, or unrelated element rather than acting on guessed UI.
  try {
    $bounds = $element.Current.BoundingRectangle
    if ($bounds.IsEmpty -or $bounds.Width -le 0 -or $bounds.Height -le 0) { return $null }
    $x = [int][Math]::Floor($bounds.Left + $bounds.Width / 2)
    $y = [int][Math]::Floor($bounds.Top + $bounds.Height / 2)
    $legacy = [OptiGods.CplMsaa]::FromPoint($x, $y)
    if (-not $legacy) { return $null }
    $info = $legacy.Current
    if (($info.State -band 0x8000) -ne 0 -or $info.Width -le 0 -or $info.Height -le 0) { return $null }
    if ($x -lt $info.Left -or $x -ge ($info.Left + $info.Width) -or $y -lt $info.Top -or $y -ge ($info.Top + $info.Height)) { return $null }
    $name = Normalize-Name $element.Current.Name
    if ($name) {
      if ($name -ne (Normalize-Name $info.Name)) { return $null }
    } elseif ($info.Left -lt ($bounds.Left - 2) -or $info.Top -lt ($bounds.Top - 2) -or ($info.Left + $info.Width) -gt ($bounds.Right + 2) -or ($info.Top + $info.Height) -gt ($bounds.Bottom + 2)) {
      return $null
    }
    return $legacy
  } catch { return $null }
}
function Elements($type) {
  @($script:root.FindAll($scope, $all) | Where-Object {
    if ($_.Current.IsOffscreen) { return $false }
    if ($_.Current.ControlType -eq $type) { return $true }
    $legacy = Get-Legacy $_
    if (-not $legacy) { return $false }
    $roles = @{ Button=43; RadioButton=45; ComboBox=46; Slider=51; ListItem=34 }
    $role = $roles[$type.ProgrammaticName.Split('.')[-1]]
    $null -ne $role -and $legacy.Current.Role -eq $role
  })
}
function Get-CplWaitLimit($seconds) {
  $limit = [DateTime]::UtcNow.AddSeconds($seconds)
  if ($script:runStart) {
    $hardStop = $script:runStart.AddSeconds(31)
    if ($hardStop -lt $limit) { $limit = $hardStop }
  }
  $limit
}
function Update-CplRoot {
  # Same reacquire as Named: the first window handle can be a splash window.
  $found = Get-Process -Name nvcplui -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if ($found) { $script:root = [System.Windows.Automation.AutomationElement]::FromHandle($found.MainWindowHandle) }
}
function Get-CplWindowTitle {
  try { return [string]$script:root.Current.Name } catch { return '(window unavailable)' }
}
function Get-CplContext {
  "Step: $($script:cplStep). Window: '$(Get-CplWindowTitle)'."
}
function Get-CplName($element) {
  # Same name rules as Named: cleaned UIA name, MSAA name when UIA has none.
  $raw = ''
  try {
    $raw = $element.Current.Name
    if ([string]::IsNullOrWhiteSpace($raw)) {
      $legacy = Get-Legacy $element
      if ($legacy) { $raw = $legacy.Current.Name }
    }
  } catch { $raw = '' }
  if ($null -eq $raw) { $raw = '' }
  Normalize-Name $raw
}
function Describe-CplControl($element, $type) {
  try {
    $c = $element.Current
    $via = 'UIA type'
    if ($c.ControlType -ne $type) { $via = 'MSAA role' }
    "'$($c.Name)' [matched by=$via; type=$($c.ControlType.ProgrammaticName); class=$($c.ClassName); enabled=$($c.IsEnabled); offscreen=$($c.IsOffscreen); hwnd=$($c.NativeWindowHandle); bounds=$($c.BoundingRectangle)]"
  } catch { "[control no longer readable: $($_.Exception.Message)]" }
}
function Get-CplReport($type) {
  # Everything of this control type (off-screen ones too) and the first names on
  # the page, so a lookup that found nothing can be explained from the log.
  try {
    $every = @($script:root.FindAll($scope, $all))
    $same = @($every | Where-Object { $_.Current.ControlType -eq $type } | Select-Object -First 8 | ForEach-Object { Describe-CplControl $_ $type })
    $names = @($every | ForEach-Object { $_.Current.Name } | Where-Object { $_ } | Select-Object -Unique -First 25) -join ' | '
    "All $($type.ProgrammaticName) controls on the page (up to 8): $($same -join ' ; '). First names on the page: $names."
  } catch { "Page report unavailable: $($_.Exception.Message)" }
}
function Wait-CplControl($type, $what, $namePattern, $seconds = 8, $pollMs = 150) {
  # Waits for exactly one visible control of this type whose cleaned name matches
  # the -like pattern. Zero or several matches are retried (pages rebuild while
  # loading) and reported with full detail when the wait runs out.
  $limit = Get-CplWaitLimit $seconds
  $started = [DateTime]::UtcNow
  $polls = 0
  $hits = @()
  $lastError = ''
  do {
    $polls++
    try {
      Update-CplRoot
      $hits = @(Elements $type | Where-Object { (Get-CplName $_) -like $namePattern })
    } catch {
      $hits = @()
      $lastError = $_.Exception.Message
    }
    if ($hits.Count -eq 1) { return $hits[0] }
    Start-Sleep -Milliseconds $pollMs
  } while ([DateTime]::UtcNow -lt $limit)
  $seen = @($hits | ForEach-Object { Describe-CplControl $_ $type })
  $found = 'none'
  if ($seen.Count -gt 0) { $found = $seen -join ' ; ' }
  $waited = [Math]::Round(([DateTime]::UtcNow - $started).TotalSeconds, 1)
  $problem = ''
  if ($lastError) { $problem = " Last lookup error: $lastError." }
  throw ("The $what is unavailable or ambiguous: the lookup found $($hits.Count) matching control(s) after $waited s and $polls poll(s); exactly 1 is required. " + (Get-CplContext) + " Matches: $found." + $problem + ' ' + (Get-CplReport $type))
}
function Get-ControlParent($element) {
  [System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($element)
}
function Test-NavigationScope($element) {
  $parent = $element
  for ($depth = 0; $depth -lt 16; $depth++) {
    $parent = Get-ControlParent $parent
    if (-not $parent) { break }
    if ($parent.Current.ControlType -eq [System.Windows.Automation.ControlType]::Tree -or $parent.Current.ClassName -eq 'SysTreeView32' -or (Normalize-Name $parent.Current.Name) -in @('Left View', 'Select a Task...')) {
      return $true
    }
  }
  return $false
}
function Test-StaticNavigation($element) {
  $current = $element.Current
  if ($current.ClassName -ne 'Static' -or $current.ControlType -notin @([System.Windows.Automation.ControlType]::Pane, [System.Windows.Automation.ControlType]::Text)) { return $false }
  if ($current.IsOffscreen -or -not $current.IsEnabled) { return $false }
  if ((Normalize-Name $current.Name) -notin @('Adjust image settings with preview', 'Manage 3D settings', 'Configure Surround, PhysX', 'Set PhysX configuration', 'Set Multi-GPU and PhysX configuration', 'Set SLI and PhysX configuration')) { return $false }
  $bounds = $current.BoundingRectangle
  if ($bounds.IsEmpty -or $bounds.Width -le 0 -or $bounds.Height -le 0) { return $false }
  Test-NavigationScope $element
}
function Test-NavigationControl($element, $legacy) {
  if ($element.Current.ControlType -eq [System.Windows.Automation.ControlType]::TreeItem) { return $true }
  if ($legacy -and $legacy.Current.Role -eq 36) { return $true }
  $action = $null
  $actionable = $element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$action)
  if (-not $actionable) {
    $actionable = $element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$action)
  }
  if (-not $actionable -and $legacy) { $actionable = $legacy.Current.Role -in @(30, 36, 43) }
  if ($actionable) { return (Test-NavigationScope $element) }
  Test-StaticNavigation $element
}
function Invoke-CplFocus($handle) {
  [OptiGods.CplInput]::Focus($handle)
}
function Get-CplFrontWindow {
  # Says who held the foreground when Windows refused to give it to NVIDIA.
  try {
    $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
    $owner = Get-Process -Id $focused.Current.ProcessId -ErrorAction Stop
    $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    "In front instead: $($owner.ProcessName) (pid $($owner.Id)), window '$($owner.MainWindowTitle)'. This script is elevated: $admin."
  } catch { "In front instead: unknown ($($_.Exception.Message))." }
}
function Focus-ControlPanel($attempts = 8, $pauseMs = 400) {
  # Windows may refuse the first foreground request (foreground lock, or the
  # window is still activating). Ask again for about 3 seconds. Nothing is
  # clicked or typed here; Click still verifies that this window is in front.
  $handle = [IntPtr]$script:root.Current.NativeWindowHandle
  $failure = ''
  for ($attempt = 1; $attempt -le $attempts; $attempt++) {
    try { Invoke-CplFocus $handle; return } catch { $failure = $_.Exception.Message }
    if ($attempt -lt $attempts) { Start-Sleep -Milliseconds $pauseMs }
  }
  throw ("$failure (asked $attempts times over about $([Math]::Round($attempts * $pauseMs / 1000, 1)) s). " + (Get-CplFrontWindow) + ' ' + (Get-CplContext))
}
function Get-ControlAtPoint($x, $y) {
  [System.Windows.Automation.AutomationElement]::FromPoint([System.Windows.Point]::new($x, $y))
}
function Send-ExactNavigationClick($element, $x, $y) {
  [OptiGods.CplInput]::Click([IntPtr]$script:root.Current.NativeWindowHandle, [IntPtr]$element.Current.NativeWindowHandle, $x, $y)
}
function Select-StaticNavigation($element) {
  if (-not (Test-StaticNavigation $element)) { throw 'Patternless NVIDIA control is not an approved visible sidebar entry.' }
  Focus-ControlPanel
  Start-Sleep -Milliseconds 100
  # Re-read after activation, in case restoring/focusing moved the window.
  if (-not (Test-StaticNavigation $element)) { throw 'NVIDIA sidebar entry changed after window activation; no click was sent.' }
  $bounds = $element.Current.BoundingRectangle
  $x = [int][Math]::Floor($bounds.Left + $bounds.Width / 2)
  $y = [int][Math]::Floor($bounds.Top + $bounds.Height / 2)
  $hit = Get-ControlAtPoint $x $y
  if (-not $hit -or ($hit.GetRuntimeId() -join ',') -ne ($element.GetRuntimeId() -join ',')) {
    throw 'NVIDIA sidebar entry is covered or cannot be hit-tested exactly; no click was sent.'
  }
  Send-ExactNavigationClick $element $x $y
}
function Named($type, $names) {
  $until = Get-CplWaitLimit 8
  do {
    # The initial MainWindowHandle can be the splash/loading window. Reacquire
    # the actual window while its navigation provider finishes initializing.
    $process = Get-Process -Name nvcplui -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if ($process) { $script:root = [System.Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle) }
    $found = @{}
    $matchingControls = @()
    foreach ($element in $script:root.FindAll($scope, $all)) {
      $legacy = Get-Legacy $element
      $hasLegacy = $null -ne $legacy
      $rawName = $element.Current.Name
      if ([string]::IsNullOrWhiteSpace($rawName) -and $hasLegacy) { $rawName = $legacy.Current.Name }
      $name = Normalize-Name $rawName
      if ($names -notcontains $name) { continue }
      $candidate = $element
      $patterns = @($candidate.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName }) -join ','
      $matchingControls += "$name [type=$($candidate.Current.ControlType.ProgrammaticName); class=$($candidate.Current.ClassName); patterns=$patterns; hwnd=$($candidate.Current.NativeWindowHandle); navigationScope=$(Test-NavigationScope $candidate); bounds=$($candidate.Current.BoundingRectangle); legacyRole=$(if ($hasLegacy) { $legacy.Current.Role } else { 'unavailable' })]"
      if ($type -eq [System.Windows.Automation.ControlType]::TreeItem) {
        if (-not (Test-NavigationControl $candidate $legacy)) { continue }
      } elseif ($candidate.Current.ControlType -ne $type) {
        $roles = @{ Button=43; RadioButton=45; ComboBox=46; Slider=51; ListItem=34 }
        $role = $roles[$type.ProgrammaticName.Split('.')[-1]]
        if (-not $hasLegacy -or $null -eq $role -or $legacy.Current.Role -ne $role) { continue }
      }
      $found[($candidate.GetRuntimeId() -join ',')] = $candidate
    }
    $items = @($found.Values)
    if ($items.Count -eq 1) { return $items[0] }
    if ($items.Count -gt 1) { throw "NVIDIA control is ambiguous: $($names -join ' / '). Found $($items.Count) usable matches. $(Get-CplContext) Matches: $($matchingControls -join ' | ')" }
    Start-Sleep -Milliseconds 150
  } while ([DateTime]::UtcNow -lt $until)
  $available = @($script:root.FindAll($scope, $all) | ForEach-Object { $_.Current.Name } | Where-Object { $_ } | Select-Object -Unique -First 25) -join ' | '
  throw "NVIDIA control did not become accessible: $($names -join ' / '). Step: $($script:cplStep). Window: $($script:root.Current.Name). Named matches: $($matchingControls -join ' | '). Available controls: $available"
}
function Select-Element($element) {
  $scroll = $null
  if ($element.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern, [ref]$scroll)) { $scroll.ScrollIntoView() }
  $pattern = $null
  if ($element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
    $pattern.Select()
  } elseif ($element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
    $pattern.Invoke()
  } elseif (Test-StaticNavigation $element) {
    Select-StaticNavigation $element
  } elseif ($null -ne ($pattern = Get-Legacy $element)) {
    if ($element.Current.ControlType -eq [System.Windows.Automation.ControlType]::TreeItem -or $pattern.Current.Role -eq 36) {
      $pattern.Select(3)
    }
    $pattern.DoDefaultAction()
  } else { throw "NVIDIA control cannot be selected safely: $($element.Current.Name)." }
  Start-Sleep -Milliseconds 250
}
function Apply-Changes {
  $apply = Wait-CplControl ([System.Windows.Automation.ControlType]::Button) 'NVIDIA Apply button' 'Apply'
  if ($apply.Current.IsEnabled) {
    Select-Element $apply
    Start-Sleep -Milliseconds 500
  }
}
function Selected-Name($combo) {
  $pattern = $null
  if ($combo.TryGetCurrentPattern([System.Windows.Automation.SelectionPattern]::Pattern, [ref]$pattern)) {
    $selection = $pattern.Current.GetSelection()
    if ($selection.Count -eq 1) { return $selection[0].Current.Name }
  }
  $pattern = Get-Legacy $combo
  if ($pattern) {
    if (-not [string]::IsNullOrWhiteSpace($pattern.Current.Value)) { return $pattern.Current.Value }
  }
  throw 'PhysX processor selection cannot be read back.'
}
function Test-ExpectedPhysxGpu($name) {
  # Control Panel may omit NVIDIA's vendor prefix, but the full model must
  # still match. Never accept Auto-select, CPU, or a different GPU model.
  $actual = (Normalize-Name $name) -replace '^NVIDIA\s+', ''
  $expected = (Normalize-Name $gpu) -replace '^NVIDIA\s+', ''
  -not [string]::IsNullOrWhiteSpace($actual) -and $actual -eq $expected
}
function Get-PreviewSlider {
  Wait-CplControl ([System.Windows.Automation.ControlType]::Slider) 'preview Performance slider' '*'
}
function Read-NativePreviewSlider($slider) {
  [OptiGods.CplTrackbar]::Read([IntPtr]$script:root.Current.NativeWindowHandle, [IntPtr]$slider.Current.NativeWindowHandle)
}
function Set-NativePreviewPerformance($slider) {
  [OptiGods.CplTrackbar]::SetMinimum([IntPtr]$script:root.Current.NativeWindowHandle, [IntPtr]$slider.Current.NativeWindowHandle)
}
function Get-PreviewState($slider) {
  $range = $null
  if ($slider.TryGetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern, [ref]$range)) {
    $state = $range.Current
    if ($state.Minimum -ge $state.Maximum -or $state.Value -lt $state.Minimum -or $state.Value -gt $state.Maximum) { throw "Preview slider range/readback is invalid (minimum $($state.Minimum), maximum $($state.Maximum), value $($state.Value)). $(Get-CplContext)" }
    return $state
  }
  # Native NVIDIA trackbars can lack RangeValue entirely, including while
  # greyed out. Read their real range/position without altering radio modes.
  Read-NativePreviewSlider $slider
}
function Set-PreviewPerformance($slider) {
  if (-not $slider.Current.IsEnabled) { throw "The preview slider is still disabled after selecting Use my preference emphasizing. $(Get-CplContext)" }
  $range = $null
  if ($slider.TryGetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern, [ref]$range)) {
    if ($range.Current.IsReadOnly) { throw "The enabled preview slider is read-only. $(Get-CplContext)" }
    $range.SetValue($range.Current.Minimum)
  } else {
    Set-NativePreviewPerformance $slider
  }
  $state = Get-PreviewState $slider
  if ($state.Value -ne $state.Minimum) { throw "Preview Performance slider did not read back at its minimum (minimum $($state.Minimum), value $($state.Value)). $(Get-CplContext)" }
}
function Assert-AdvancedPreview {
  $advanced = Named ([System.Windows.Automation.ControlType]::RadioButton) @('Use the advanced 3D image settings')
  $selection = $null
  $seen = 'neither a selection pattern nor an MSAA state could be read'
  if ($advanced.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selection)) {
    if ($selection.Current.IsSelected) { return }
    $seen = 'the selection pattern reports IsSelected=False'
  } else {
    $legacy = Get-Legacy $advanced
    if ($legacy -and ($legacy.Current.State -band 0x10) -ne 0) { return }
    if ($legacy) {
      $hex = '{0:X}' -f [int]$legacy.Current.State
      $seen = "the MSAA state 0x$hex has no selected bit"
    }
  }
  throw "Use the advanced 3D image settings did not remain selected; no complete preset success was recorded. Saw: $seen. $(Get-CplContext)"
}
function Assert-PersistedCplSettings {
  Select-Element (Named ([System.Windows.Automation.ControlType]::TreeItem) @('Adjust image settings with preview'))
  Assert-AdvancedPreview
  $state = Get-PreviewState (Get-PreviewSlider)
  if ($state.Value -ne $state.Minimum) { throw "The remembered Performance slider did not survive page reload (minimum $($state.Minimum), value $($state.Value)). $(Get-CplContext)" }
  Select-Element (Named ([System.Windows.Automation.ControlType]::TreeItem) @('Configure Surround, PhysX', 'Set PhysX configuration', 'Set Multi-GPU and PhysX configuration', 'Set SLI and PhysX configuration'))
  $combos = @(Elements ([System.Windows.Automation.ControlType]::ComboBox))
  if ($combos.Count -ne 1 -or -not (Test-ExpectedPhysxGpu (Selected-Name $combos[0]))) { throw 'PhysX GPU selection did not survive page reload.' }
}

function Get-NvidiaStoreTarget($package) {
  if ($package.Name -ne 'NVIDIACorp.NVIDIAControlPanel' -or $package.PackageFamilyName -notmatch '^NVIDIACorp\.NVIDIAControlPanel_[A-Za-z0-9]+$') {
    throw 'NVIDIA Control Panel package identity is invalid.'
  }
  $manifest = Get-AppxPackageManifest -Package $package.PackageFullName -ErrorAction Stop
  $apps = @($manifest.Package.Applications.Application | Where-Object {
    $_.Executable -match '(^|[\\/])nvcplui\.exe$'
  })
  if ($apps.Count -ne 1 -or $apps[0].Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') {
    throw 'The registered NVIDIA Control Panel application is unavailable or ambiguous.'
  }
  $location = [IO.Path]::GetFullPath($package.InstallLocation).TrimEnd('\') + '\'
  $executable = [IO.Path]::GetFullPath((Join-Path $location $apps[0].Executable))
  if (-not $executable.StartsWith($location, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'NVIDIA Control Panel executable is outside its registered package.'
  }
  [pscustomobject]@{
    Executable = $executable
    AppId = "$($package.PackageFamilyName)!$($apps[0].Id)"
  }
}
function Assert-NvidiaPublisher($path) {
  if (-not (Test-Path -LiteralPath $path)) { throw 'The registered NVIDIA Control Panel executable is missing.' }
  $signature = Get-AuthenticodeSignature -LiteralPath $path
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'NVIDIA') {
    throw 'NVIDIA Control Panel executable did not pass publisher trust verification.'
  }
}
function Start-NvidiaControlPanel {
  $package = Get-AppxPackage -Name 'NVIDIACorp.NVIDIAControlPanel' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($package) {
    $target = Get-NvidiaStoreTarget $package
    Assert-NvidiaPublisher $target.Executable
    # Store/DCH apps must be activated through their registered identity.
    # Direct CreateProcess on the protected WindowsApps EXE can be denied,
    # especially from the elevated optimizer. Explorer delegates to the shell.
    $script:launchMode = "registered Store app $($target.AppId)"
    try {
      Start-Process -FilePath (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList @("shell:AppsFolder\$($target.AppId)") -ErrorAction Stop | Out-Null
    } catch {
      throw "Windows could not activate NVIDIA Control Panel through its registered Store entry: $($_.Exception.Message). Open NVIDIA Control Panel from Start, then retry. No preset success was recorded."
    }
    return
  }
  $path = Join-Path $env:ProgramFiles 'NVIDIA Corporation\Control Panel Client\nvcplui.exe'
  if (-not (Test-Path -LiteralPath $path)) {
    throw 'NVIDIA Control Panel is required to verify PhysX and the preview slider. Open it from Start, then retry. No full-preset success was recorded.'
  }
  Assert-NvidiaPublisher $path
  $script:launchMode = 'signed desktop executable'
  try {
    Start-Process -FilePath $path -WorkingDirectory (Split-Path -Parent $path) -ErrorAction Stop | Out-Null
  } catch {
    throw "Windows could not launch the desktop NVIDIA Control Panel: $($_.Exception.Message). Open NVIDIA Control Panel from Start, then retry. No preset success was recorded."
  }
}

$launchMode = 'already-open Control Panel'
$step = $env:OPTI_CPL_STEP
if ($step -notin @('preview', 'open')) { throw 'Only preview Performance and opening Control Panel are supported; PhysX automation has been removed.' }
if ($step -eq 'open') {
  # Preserve the repair action's service recovery, without applying settings.
  foreach ($name in @('NVDisplay.ContainerLocalSystem','NVDisplay.ContainerLS','NvContainerLocalSystem')) {
    $service = Get-Service -Name $name -ErrorAction SilentlyContinue
    if ($service) {
      if ($service.StartType -eq 'Disabled') { Set-Service -InputObject $service -StartupType Automatic -ErrorAction SilentlyContinue }
      if ($service.Status -ne 'Running') { Start-Service -InputObject $service -ErrorAction SilentlyContinue }
    }
  }
}
$existingPanelIds = @(Get-Process -Name nvcplui -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
function Close-OwnedControlPanel {
  # Never close a panel that the user already had open, or hide a failed run.
  if ($launchMode -eq 'already-open Control Panel') { return }
  if ($process -and $process.Id -notin $existingPanelIds) {
    try { $null = $process.CloseMainWindow() } catch { Write-Warning 'Preset verification succeeded, but the opened Control Panel window could not be closed.' }
  }
}
$process = Get-Process -Name nvcplui -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $process) {
  Start-NvidiaControlPanel
}
$deadline = [DateTime]::UtcNow.AddSeconds(15)
do {
  $process = Get-Process -Name nvcplui -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if ($process) { $root = [System.Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle) }
  if (-not $root) { Start-Sleep -Milliseconds 100 }
} while (-not $root -and [DateTime]::UtcNow -lt $deadline)
if (-not $root) { throw "NVIDIA Control Panel did not expose an accessible desktop window within 15 seconds (launch: $launchMode). Open NVIDIA Control Panel from Start, then retry. No preset success was recorded." }
if ($step -eq 'open') {
  # A launcher exit or a background process is not proof of an open panel.
  # Leave the verified window open for the user; do not navigate or apply.
  Write-Output 'NVIDIA Control Panel window verified.'
  return
}
$previewPage = $null
$script:cplStep = 'find the Adjust image settings with preview entry in the sidebar'
if ($step -ne 'physx') { $previewPage = Named ([System.Windows.Automation.ControlType]::TreeItem) @('Adjust image settings with preview') }
$physxNames = @('Configure Surround, PhysX', 'Set PhysX configuration', 'Set Multi-GPU and PhysX configuration', 'Set SLI and PhysX configuration')
$physxPage = $null
if ($step -ne 'preview') { $physxPage = Named ([System.Windows.Automation.ControlType]::TreeItem) $physxNames }
if ($env:OPTI_CPL_PREFLIGHT -eq '1') {
  $script:cplStep = 'preflight (read-only): open the preview page'
  Select-Element $previewPage
  $script:cplStep = 'preflight (read-only): find the advanced 3D radio and the slider'
  $null = Named ([System.Windows.Automation.ControlType]::RadioButton) @('Use the advanced 3D image settings')
  $null = Get-PreviewState (Get-PreviewSlider)
  Select-Element $physxPage
  $preflightCombos = @(Elements ([System.Windows.Automation.ControlType]::ComboBox))
  if ($preflightCombos.Count -ne 1) { throw 'PhysX dropdown is not safely accessible; the global profile has not been changed.' }
  $null = Selected-Name $preflightCombos[0]
  Write-Output 'NVIDIA Control Panel navigation verified.'
  Close-OwnedControlPanel
  return
}
if ($env:OPTI_CPL_VERIFY_ONLY -eq '1') {
  if ($step -eq 'preview') {
    $script:cplStep = 'verify-only run: open the preview page'
    Select-Element $previewPage
    $script:cplStep = 'verify-only run: check that advanced 3D is selected'
    Assert-AdvancedPreview
    $script:cplStep = 'verify-only run: read the preview slider'
    $state = Get-PreviewState (Get-PreviewSlider)
    if ($state.Value -ne $state.Minimum) { throw "The remembered preview Performance slider is not at Performance (minimum $($state.Minimum), value $($state.Value)). $(Get-CplContext)" }
    Write-Output 'Preview Performance and advanced 3D mode verified.'
    Close-OwnedControlPanel
    return
  }
  if ($step -eq 'physx') {
    Select-Element $physxPage
    $combos = @(Elements ([System.Windows.Automation.ControlType]::ComboBox))
    if ($combos.Count -ne 1 -or -not (Test-ExpectedPhysxGpu (Selected-Name $combos[0]))) { throw 'PhysX GPU selection is not the exact NVIDIA GPU.' }
    Write-Output 'PhysX GPU selection verified.'
    Close-OwnedControlPanel
    return
  }
  Assert-PersistedCplSettings
  Write-Output 'PhysX GPU and preview Performance verified.'
  Close-OwnedControlPanel
  return
}
if ($step -ne 'physx') {
$script:cplStep = 'change run: open the preview page'
Select-Element (Named ([System.Windows.Automation.ControlType]::TreeItem) @('Adjust image settings with preview'))
$script:cplStep = 'change run: wait for the "Use my preference emphasizing" radio'
$preference = Wait-CplControl ([System.Windows.Automation.ControlType]::RadioButton) 'preview preference control' 'Use my preference emphasizing*'
$script:cplStep = 'change run: select "Use my preference emphasizing"'
Select-Element $preference
$script:cplStep = 'change run: find the slider and set it to Performance'
Set-PreviewPerformance (Get-PreviewSlider)
$script:cplStep = 'change run: Apply after preference and slider'
Apply-Changes
# Retain the explicit Manage 3D preset, rather than letting the simple preview
# preference override it. The remembered slider stays at Performance.
$script:cplStep = 'change run: select "Use the advanced 3D image settings"'
Select-Element (Named ([System.Windows.Automation.ControlType]::RadioButton) @('Use the advanced 3D image settings'))
$script:cplStep = 'change run: Apply after advanced 3D'
Apply-Changes
$script:cplStep = 'change run: check advanced 3D is still selected'
Assert-AdvancedPreview
$script:cplStep = 'change run: read the slider back'
$state = Get-PreviewState (Get-PreviewSlider)
if ($state.Value -ne $state.Minimum) { throw "Preview Performance slider did not persist. No full-preset success was recorded. (minimum $($state.Minimum), value $($state.Value)). $(Get-CplContext)" }
if ($step -eq 'preview') {
  $script:cplStep = 'change run: leave to Manage 3D settings'
  Select-Element (Named ([System.Windows.Automation.ControlType]::TreeItem) @('Manage 3D settings'))
  $script:cplStep = 'change run: reopen the preview page'
  Select-Element (Named ([System.Windows.Automation.ControlType]::TreeItem) @('Adjust image settings with preview'))
  $script:cplStep = 'change run: check advanced 3D after reopening'
  Assert-AdvancedPreview
  $script:cplStep = 'change run: read the slider after reopening'
  $state = Get-PreviewState (Get-PreviewSlider)
  if ($state.Value -ne $state.Minimum) { throw "The remembered preview Performance slider did not survive page reload (minimum $($state.Minimum), value $($state.Value)). $(Get-CplContext)" }
  Write-Output 'Preview Performance and advanced 3D mode verified.'
  Close-OwnedControlPanel
  return
}
}

Select-Element (Named ([System.Windows.Automation.ControlType]::TreeItem) @('Configure Surround, PhysX', 'Set PhysX configuration', 'Set Multi-GPU and PhysX configuration', 'Set SLI and PhysX configuration'))
$combos = @(Elements ([System.Windows.Automation.ControlType]::ComboBox))
if ($combos.Count -ne 1) { throw 'The PhysX processor dropdown cannot be identified safely.' }
$combo = $combos[0]
if (-not (Test-ExpectedPhysxGpu (Selected-Name $combo))) {
  $expansion = $null
  if ($combo.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$expansion)) {
    $expansion.Expand()
  } elseif ($null -ne ($expansion = Get-Legacy $combo)) {
    try { $expansion.DoDefaultAction() } catch {
      # Some MSAA providers expose Value but no default action. Focused
      # Alt+Down is the standard combo expansion, never a guessed coordinate.
      $combo.SetFocus()
      $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
      if (($focused.GetRuntimeId() -join ',') -ne ($combo.GetRuntimeId() -join ',')) { throw 'PhysX dropdown did not receive focus; no keyboard input was sent.' }
      Add-Type -AssemblyName System.Windows.Forms
      [System.Windows.Forms.SendKeys]::SendWait('%{DOWN}')
    }
  } else { throw 'PhysX dropdown cannot be opened safely.' }
  Start-Sleep -Milliseconds 200
  $desktop = [System.Windows.Automation.AutomationElement]::RootElement
  $condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::ListItem)
  $items = @($desktop.FindAll($scope, $condition) | Where-Object { (Test-ExpectedPhysxGpu $_.Current.Name) -and -not $_.Current.IsOffscreen -and $_.Current.ProcessId -eq $process.Id })
  if ($items.Count -ne 1) { throw 'The exact PhysX GPU is unavailable or ambiguous. Auto-select was not accepted as success.' }
  Select-Element $items[0]
  Apply-Changes
}
if (-not (Test-ExpectedPhysxGpu (Selected-Name $combo))) { throw 'PhysX processor did not read back as the exact NVIDIA GPU.' }
if ($step -eq 'physx') {
  Select-Element (Named ([System.Windows.Automation.ControlType]::TreeItem) @('Manage 3D settings'))
  Select-Element (Named ([System.Windows.Automation.ControlType]::TreeItem) $physxNames)
  $combos = @(Elements ([System.Windows.Automation.ControlType]::ComboBox))
  if ($combos.Count -ne 1 -or -not (Test-ExpectedPhysxGpu (Selected-Name $combos[0]))) { throw 'PhysX GPU selection did not survive page reload.' }
  Write-Output 'PhysX GPU selection verified.'
  Close-OwnedControlPanel
  return
}
Assert-PersistedCplSettings
Write-Output 'PhysX GPU and preview Performance verified.'
Close-OwnedControlPanel
