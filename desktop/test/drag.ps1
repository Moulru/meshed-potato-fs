# Opens a folder in File Explorer and drags with the real mouse from (x, y) into it.
param($Folder, [int]$X, [int]$Y)
Add-Type -Namespace Win -Name Mouse -MemberDefinition @"
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr w, System.IntPtr after, int x, int y, int cx, int cy, uint f);
[DllImport("user32.dll")] public static extern System.IntPtr WindowFromPoint(long p);
[DllImport("user32.dll")] public static extern System.IntPtr GetAncestor(System.IntPtr w, uint f);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, System.UIntPtr e);
"@
$leaf = Split-Path $Folder -Leaf
Start-Process explorer.exe $Folder
$shell = New-Object -ComObject Shell.Application
for ($i = 0; $i -lt 40 -and -not $window; $i++) {
  Start-Sleep -Milliseconds 500
  $window = $shell.Windows() | Where-Object { $_.LocationURL -like "*$leaf" } | Select-Object -First 1
}
if (-not $window) { throw "File Explorer did not open" }
$window.Left = 570; $window.Top = 0; $window.Width = 440; $window.Height = 600
[Win.Mouse]::SetWindowPos([IntPtr]$window.HWND, [IntPtr](-1), 0, 0, 0, 0, 3) | Out-Null # above other windows
Start-Sleep -Seconds 2
$toX = 850; $toY = 400
$under = [Win.Mouse]::GetAncestor([Win.Mouse]::WindowFromPoint(([long]$toY -shl 32) -bor $toX), 2)
if ($under -ne [IntPtr]$window.HWND) { throw "another window covers File Explorer" }
[Win.Mouse]::SetCursorPos($X, $Y) | Out-Null
Start-Sleep -Milliseconds 300
[Win.Mouse]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
for ($i = 1; $i -le 40; $i++) {
  [Win.Mouse]::SetCursorPos($X + ($toX - $X) * $i / 40, $Y + ($toY - $Y) * $i / 40) | Out-Null
  [Win.Mouse]::mouse_event(1, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 40
}
Start-Sleep -Milliseconds 700
[Win.Mouse]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Seconds 4
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
[System.Drawing.Graphics]::FromImage($bmp).CopyFromScreen(0, 0, 0, 0, $bmp.Size)
if ($env:SHOTS) { $bmp.Save((Join-Path $env:SHOTS "dropped.png")) }
Get-ChildItem $Folder -Force | Out-String | Write-Host
$window.Quit()
