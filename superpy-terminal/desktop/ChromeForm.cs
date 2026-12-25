using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;

namespace SuperPyTerminal;

// Keep the actual Form, system menu and sizing styles. Only the frame is drawn here.
// The draggable region and maximize target are still non-client Windows hit targets.
internal class ChromeForm : Form
{
    internal readonly Panel Body = new() { TabIndex = 0 };
    internal Size ContentSize { get; set; }
    internal readonly ToolTip Hints = new() { ShowAlways = true, InitialDelay = 460 };
    internal Brand.Palette Colors { get; private set; } = Brand.Colors(false);
    internal int Px(int dip) => (int)Math.Round(dip * DeviceDpi / 96.0, MidpointRounding.AwayFromZero);
    internal bool Compact => ClientSize.Width < Px(560);
    internal int BarHeight => Px(34);
    internal int Inset => WindowState == FormWindowState.Maximized ? 0 : Px(Resizable ? 4 : 1);

    readonly ChromeButton minimize, maximize, close;
    bool light, active;
    ChromeButton? pressedCommand;
    string badge = "", detail = "", scope = "";
    bool live;
    bool Resizable => FormBorderStyle == FormBorderStyle.Sizable;
    protected WindowNavigator? Navigator { get; private set; }
    internal int ContentTop => BarHeight + (Navigator?.Pinned == true ? Px(32) : 0);

    public ChromeForm()
    {
        DoubleBuffered = true;
        ResizeRedraw = true;
        Controls.Add(Body);
        ChromeButton Command(string name, Action action, int kind)
        {
            var b = new ChromeButton(name, (g, button) => DrawCommand(g, button, kind)) { TabStop = false };
            b.Click += (_, _) => action();
            Hints.SetToolTip(b, name);
            Controls.Add(b);
            return b;
        }
        minimize = Command("最小化", MinimizeWindow, 0);
        minimize.PassThrough = true;
        maximize = Command("最大化", Zoom, 1);
        maximize.PassThrough = true;
        close = Command("關閉", Close, 2);
        BackColor = Colors.Background;
        Body.BackColor = BackColor;
    }

    internal void FrameTheme(bool useLight)
    {
        light = useLight;
        Colors = Brand.Colors(light);
        Body.BackColor = BackColor = Colors.Background;
        ForeColor = Colors.Ink;
        if (IsHandleCreated) MatchBorder();
        RedrawFrame();
    }

    internal void Caption(string tag, string subject, string environment, bool real)
    {
        (badge, detail, scope, live) = (tag, subject, environment, real);
        Invalidate(new Rectangle(0, 0, Width, BarHeight));
    }

    protected void EnableNavigation(int slot, Action<WindowEntry> select)
    {
        Navigator = new WindowNavigator(this, slot, select);
        PerformLayout();
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        MatchBorder();
    }

    protected override void OnLoad(EventArgs e)
    {
        if (!ContentSize.IsEmpty)
            Size = new Size(Px(ContentSize.Width) + 2 * Inset, Px(ContentSize.Height) + ContentTop + Inset);
        base.OnLoad(e);
    }

    // Paint the complete form, including native child controls, before the
    // first visible frame. There is no delay or message pump on the login path.
    protected void ComposeFirstFrame()
    {
        PerformLayout();
        const uint invalidate = 1, erase = 4, allChildren = 0x80, updateNow = 0x100;
        if (!RedrawWindow(Handle, 0, 0, invalidate | erase | allChildren | updateNow))
            Refresh();
    }

    internal void RedrawFrame()
    {
        if (close == null || IsDisposed) return;
        Invalidate();
        minimize.Invalidate();
        maximize.Invalidate();
        close.Invalidate();
        Navigator?.Repaint();
    }

    protected override void OnActivated(EventArgs e)
    {
        base.OnActivated(e);
        active = true;
        RedrawFrame();
    }

    protected override void OnDeactivate(EventArgs e)
    {
        base.OnDeactivate(e);
        active = false;
        RedrawFrame();
    }

    protected override void OnTextChanged(EventArgs e)
    {
        base.OnTextChanged(e);
        Invalidate(new Rectangle(0, 0, Width, BarHeight));
    }

    protected override void OnLayout(LayoutEventArgs e)
    {
        base.OnLayout(e);
        if (close == null || WindowState == FormWindowState.Minimized) return;
        int w = ClientSize.Width, edge = Inset, y = edge, h = BarHeight - y - 1;
        int x = w - edge, buttonWidth = Px(Compact ? 33 : 44);
        void Position(ChromeButton b, bool show)
        {
            b.Visible = show;
            if (show) b.SetBounds(x -= buttonWidth, y, buttonWidth, h);
        }
        Position(close, true);
        Position(maximize, MaximizeBox);
        Position(minimize, MinimizeBox);
        var label = WindowState == FormWindowState.Maximized ? "還原" : "最大化";
        if (maximize.AccessibleName != label)
        {
            maximize.AccessibleName = label;
            Hints.SetToolTip(maximize, label);
        }
        Navigator?.Layout(x, y, h);
        Body.SetBounds(edge, ContentTop, Math.Max(0, w - 2 * edge), Math.Max(0, ClientSize.Height - ContentTop - edge));
        Invalidate();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        if (close == null || WindowState == FormWindowState.Minimized) return;
        var g = e.Graphics;
        var p = Colors;
        int w = ClientSize.Width, h = BarHeight;
        using var band = new SolidBrush(p.Field);
        g.FillRectangle(band, 0, 0, w, h);
        using var border = new Pen(Color.FromArgb(active ? 128 : 68, active ? p.Accent : p.Muted));
        g.DrawRectangle(border, 0, 0, w - 1, ClientSize.Height - 1);
        using var baseline = new Pen(Color.FromArgb(52, p.Muted));
        g.DrawLine(baseline, 0, h - 1, w, h - 1);
        int top = Inset, mid = (top + h - 1) / 2;
        var markColor = active ? p.Accent : p.Muted;
        Brand.DrawMark(g, new Rectangle(Px(11), mid - Px(8), Px(19), Px(16)), markColor);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using var slash = new SolidBrush(markColor);
        g.FillPolygon(slash, new Point[] { new(Px(42), mid - Px(9)), new(Px(44), mid - Px(9)),
            new(Px(38), mid + Px(9)), new(Px(36), mid + Px(9)) });
        int left = Px(51);
        int right = (Navigator?.Toggle.Left ?? (MinimizeBox ? minimize.Left : close.Left)) - Px(8);
        using var main = ChromeInk.Font(Px(13), true);
        using var small = ChromeInk.Font(Px(12));
        if (scope.Length > 0)
        {
            string mode = Compact ? live ? "實單" : "" : scope;
            if (mode.Length > 0)
            {
                int sw = ChromeInk.Measure(g, mode, small) + Px(16);
                right -= sw;
                var color = live ? p.Warning : p.Muted;
                if (live) ChromeInk.Plate(g, new Rectangle(right, mid - Px(11), sw, Px(22)), Px(5), Color.FromArgb(26, color));
                ChromeInk.Text(g, mode, small, color, new Rectangle(right, top, sw, h - top), true);
                right -= Px(5);
            }
        }
        string tag = badge.Length > 0 ? badge : Text.Replace("Super Powers　｜　", "", StringComparison.Ordinal);
        var subject = detail;
        if (Compact && subject.Length > 0 && right - left < ChromeInk.Measure(g, tag, main) + Px(66))
        {
            // In a very narrow ticket, keep the code next to the real-order warning.
            tag = detail.Split(' ', 2)[0];
            subject = badge;
        }
        int tw = Math.Min(right - left, ChromeInk.Measure(g, tag, main) + Px(2));
        ChromeInk.Text(g, tag, main, active ? p.Ink : p.Muted, new Rectangle(left, top, tw, h - top));
        left += tw + Px(12);
        if (subject.Length > 0 && right - left >= Px(31))
            ChromeInk.Text(g, subject, small, active ? p.AccentText : p.Muted, new Rectangle(left, top, right - left, h - top));
    }

    void DrawCommand(Graphics g, ChromeButton b, int kind)
    {
        var p = Colors;
        g.Clear(p.Field);
        int w = b.Width, h = b.Height, cx = w / 2, cy = h / 2;
        bool hot = b.Hot || b.Pressed;
        if (hot)
        {
            var fill = kind == 2 ? Color.FromArgb(203, 43, 37) : Color.FromArgb(b.Pressed ? 60 : 36, p.Accent);
            ChromeInk.Plate(g, new Rectangle(0, 0, w, h), Px(6), fill);
        }
        using var pen = new Pen(hot && kind == 2 ? Color.White : hot ? p.AccentText : active ? p.Ink : p.Muted,
            Math.Max(1f, DeviceDpi / 90f));
        int r = Px(5);
        if (kind == 0) g.DrawLine(pen, cx - r, cy + Px(3), cx + r, cy + Px(3));
        else if (kind == 1)
        {
            if (WindowState == FormWindowState.Maximized)
            {
                int d = Px(3);
                g.DrawLines(pen, new[] { new Point(cx - r + d, cy - r + d), new(cx - r + d, cy - r),
                    new(cx + r, cy - r), new(cx + r, cy + r - d), new(cx + r - d, cy + r - d) });
                g.DrawRectangle(pen, cx - r, cy - r + d, r * 2 - d, r * 2 - d);
            }
            else g.DrawRectangle(pen, cx - r, cy - r, r * 2, r * 2);
        }
        else
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.DrawLine(pen, cx - r, cy - r, cx + r, cy + r);
            g.DrawLine(pen, cx - r, cy + r, cx + r, cy - r);
        }
    }

    void MatchBorder()
    {
        if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000)) return;
        int dark = light ? 0 : 1, border = ColorTranslator.ToWin32(Colors.Field);
        DwmSetWindowAttribute(Handle, 20, ref dark, 4);
        DwmSetWindowAttribute(Handle, 34, ref border, 4);
    }

    void MinimizeWindow()
    {
        if (MinimizeBox && WindowState != FormWindowState.Minimized)
            WindowState = FormWindowState.Minimized;
    }
    void Zoom() => SystemCommand(WindowState == FormWindowState.Maximized ? 0xf120 : 0xf030);
    void SystemCommand(int command) => SendMessage(Handle, 0x0112, command, 0);

    // Windows can restrict foreground activation. A newly requested window gets one
    // lift only, never a permanent always-on-top flag or a later focus-stealing timer.
    internal void Reveal()
    {
        if (WindowState == FormWindowState.Minimized) ShowWindow(Handle, 9); // SW_RESTORE
        if (GetForegroundWindow() == Handle || SetForegroundWindow(Handle)) return;
        const uint flags = 0x0001 | 0x0002 | 0x0010 | 0x0200; // keep size, position, activation and owner order
        if (SetWindowPos(Handle, -1, 0, 0, 0, 0, flags))
            SetWindowPos(Handle, -2, 0, 0, 0, 0, flags);
        SetForegroundWindow(Handle);
    }

    internal void GrantForeground(int pid)
    {
        if (pid > 0 && GetForegroundWindow() == Handle) AllowSetForegroundWindow(pid);
    }

    int Hit(Point p)
    {
        int edge = Inset, corner = Px(10), w = ClientSize.Width, h = ClientSize.Height;
        if (Resizable && edge > 0)
        {
            if (p.Y < edge) return p.X < corner ? 13 : p.X >= w - corner ? 14 : 12;
            if (p.Y >= h - edge) return p.X < corner ? 16 : p.X >= w - corner ? 17 : 15;
            if (p.X < edge) return p.Y < corner ? 13 : p.Y >= h - corner ? 16 : 10;
            if (p.X >= w - edge) return p.Y < corner ? 14 : p.Y >= h - corner ? 17 : 11;
        }
        if (p.Y >= BarHeight) return 1; // HTCLIENT
        if (MaximizeBox && maximize.Bounds.Contains(p)) return 9; // HTMAXBUTTON enables Windows snap layouts
        if (MinimizeBox && minimize.Bounds.Contains(p)) return 8; // HTMINBUTTON
        if (close.Bounds.Contains(p) || Navigator?.Toggle.Bounds.Contains(p) == true) return 1;
        return p.X < Px(34) ? 3 : 2; // HTSYSMENU, HTCAPTION
    }

    protected override void WndProc(ref Message m)
    {
        const int CalcSize = 0x0083, HitTest = 0x0084, NcActivate = 0x0086;
        const int NcMove = 0x00a0, NcLeave = 0x02a2, NcDown = 0x00a1, NcDouble = 0x00a3;
        switch (m.Msg)
        {
            case 0x0317: // WM_PRINT: tools must capture this frame, not draw a second classic caption
                m.LParam &= ~2;
                break;
            case CalcSize when m.WParam != 0:
                // A maximized resizable window extends under the monitor edges.
                // Inset by the actual frame width calculated for this monitor.
                if (IsZoomed(m.HWnd))
                {
                    int left = Marshal.ReadInt32(m.LParam), top = Marshal.ReadInt32(m.LParam, 4);
                    base.WndProc(ref m);
                    Marshal.WriteInt32(m.LParam, 4, top + Marshal.ReadInt32(m.LParam) - left);
                }
                m.Result = 0;
                return;
            case NcActivate:
                m.LParam = -1; // do not redraw a system caption over the custom one
                break;
            case HitTest when close != null:
                var pos = new Point(unchecked((int)m.LParam));
                m.Result = Hit(PointToClient(pos));
                return;
            case NcMove when maximize != null:
                if (m.WParam == 8 || m.WParam == 9)
                {
                    bool tracking = minimize.Hot || maximize.Hot;
                    minimize.Hot = m.WParam == 8;
                    maximize.Hot = m.WParam == 9;
                    if (!tracking)
                    {
                        var track = new MouseTrack { Size = Marshal.SizeOf<MouseTrack>(), Flags = 0x12, Window = Handle };
                        TrackMouseEvent(ref track);
                    }
                    return;
                }
                minimize.Hot = maximize.Hot = false;
                break;
            case NcLeave when maximize != null:
                minimize.Hot = maximize.Hot = false;
                break;
            case NcDown or NcDouble when m.WParam == 8 && MinimizeBox:
            case NcDown or NcDouble when m.WParam == 9 && MaximizeBox:
                pressedCommand = m.WParam == 8 ? minimize : maximize;
                pressedCommand.Pressed = true;
                Capture = true;
                return;
        }
        base.WndProc(ref m);
    }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        var button = pressedCommand;
        if (button != null && e.Button == MouseButtons.Left)
        {
            bool inside = button.Bounds.Contains(e.Location);
            Capture = false;
            if (inside) button.PerformClick();
        }
        base.OnMouseUp(e);
    }

    protected override void OnMouseCaptureChanged(EventArgs e)
    {
        if (pressedCommand != null && !Capture)
        {
            pressedCommand.Pressed = pressedCommand.Hot = false;
            pressedCommand = null;
        }
        base.OnMouseCaptureChanged(e);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            Hints.Dispose();
            Navigator?.Dispose();
        }
        base.Dispose(disposing);
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MouseTrack { internal int Size, Flags; internal nint Window; internal int Hover; }

    [DllImport("user32.dll")] static extern bool TrackMouseEvent(ref MouseTrack track);
    [DllImport("user32.dll")] static extern bool RedrawWindow(nint window, nint region, nint update, uint flags);
    [DllImport("user32.dll")] static extern bool IsZoomed(nint hwnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(nint hwnd, int command);
    [DllImport("user32.dll")] static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(nint hwnd);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);
    [DllImport("user32.dll")] static extern bool SetWindowPos(nint hwnd, nint after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern nint SendMessage(nint hwnd, int message, nint wParam, nint lParam);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(nint hwnd, int attr, ref int value, int size);
}

internal static class ChromeInk
{
    internal static Font Font(int pixels, bool bold = false) =>
        new("Microsoft JhengHei UI", pixels, bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel);
    const TextFormatFlags Format = TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter |
        TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis;
    internal static int Measure(Graphics g, string text, Font font) =>
        TextRenderer.MeasureText(g, text, font, new Size(32767, 512), Format & ~TextFormatFlags.EndEllipsis).Width;
    internal static void Text(Graphics g, string text, Font font, Color color, Rectangle r, bool center = false)
    {
        if (r.Width > 0 && r.Height > 0)
            TextRenderer.DrawText(g, text, font, r, color, Format | (center ? TextFormatFlags.HorizontalCenter : 0));
    }
    internal static void Plate(Graphics g, Rectangle r, int cut, Color fill)
    {
        using var ink = new SolidBrush(fill);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.FillPolygon(ink, new Point[] { new(r.Left + cut, r.Top), new(r.Right, r.Top), new(r.Right, r.Bottom - cut),
            new(r.Right - cut, r.Bottom), new(r.Left, r.Bottom), new(r.Left, r.Top + cut) });
    }
}

internal sealed class ChromeButton : Button
{
    readonly Action<Graphics, ChromeButton> draw;
    bool hot, pressed;
    internal bool PassThrough;
    internal bool Hot { get => hot; set { if (value != hot) { hot = value; Invalidate(); } } }
    internal bool Pressed { get => pressed; set { if (value != pressed) { pressed = value; Invalidate(); } } }

    internal ChromeButton(string name, Action<Graphics, ChromeButton> draw)
    {
        this.draw = draw;
        AccessibleName = name;
        FlatStyle = FlatStyle.Flat;
        FlatAppearance.BorderSize = 0;
        DoubleBuffered = true;
        UseVisualStyleBackColor = false;
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        draw(e.Graphics, this);
        if (Focused && ShowFocusCues)
            ControlPaint.DrawFocusRectangle(e.Graphics, Rectangle.Inflate(ClientRectangle, -3, -3));
    }
    protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); Hot = true; }
    protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); Hot = false; }
    protected override void OnMouseDown(MouseEventArgs e) { base.OnMouseDown(e); Pressed = true; }
    protected override void OnMouseUp(MouseEventArgs e) { base.OnMouseUp(e); Pressed = false; }
    protected override void OnMouseCaptureChanged(EventArgs e) { base.OnMouseCaptureChanged(e); if (!Capture) Pressed = false; }
    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x84 && PassThrough) { m.Result = -1; return; }
        base.WndProc(ref m);
    }
}
