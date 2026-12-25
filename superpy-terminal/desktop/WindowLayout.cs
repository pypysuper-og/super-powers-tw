using System.Text.Json;

namespace SuperPyTerminal;

// Stored coordinates are relative to the screen's usable area. They never
// travel from a web form, agent proposal or command-line argument.
internal sealed record Placement(string display, int x, int y, int width, int height,
    int areaWidth, int areaHeight, bool maximized);

internal static class WindowLayout
{
    // A normal window can still look maximized when it fills the work area.
    // Leave room for the previous title bar, even on a small or scaled desktop.
    internal static Rectangle Workspace(Rectangle area, int dpi, int slot, bool extra)
    {
        int Px(int dip) => (int)Math.Round(dip * dpi / 96d);
        int w = Math.Clamp(Math.Min(Px(extra ? 1160 : 1480), area.Width * (extra ? 84 : 94) / 100),
            Math.Min(700, area.Width - 12), area.Width - 12);
        int h = Math.Clamp(Math.Min(Px(extra ? 794 : 938), area.Height * (extra ? 84 : 93) / 100),
            Math.Min(500, area.Height - 12), area.Height - 12);
        int dx = area.Width - w, dy = area.Height - h;
        int x = dx / 2, y = dy / 2;
        if (extra)
        {
            int i = Math.Max(0, slot - 1);
            int left = Math.Max(6, x - Px(92)), top = Math.Max(6, y - Px(52));
            x = left + (dx - 2 * left) * (i % 5) / 4;
            y = top + (dy - 2 * top) * ((i + 1 + i / 5 * 2) % 5) / 4;
        }
        return new Rectangle(area.Left + x, area.Top + y, w, h);
    }

    internal static Rectangle Ticket(Rectangle area, int dpi, int index)
    {
        int Px(int dip) => (int)Math.Round(dip * dpi / 96d);
        int gap = Px(8);
        int w = Math.Min(area.Width - gap * 2, Px(378)), h = Math.Min(area.Height - gap * 2, Px(696));
        int columns = Math.Max(1, (area.Width - gap) / (w + gap));
        int rows = Math.Max(1, (area.Height - gap) / (h + gap));
        int i = index - 1, layer = i / (columns * rows);
        int left = area.Right - (1 + i % columns) * (w + gap) - layer * Px(26);
        int top = area.Top + gap + i / columns % rows * (h + gap) + layer * Px(26);
        return new Rectangle(Math.Max(area.Left + gap, left), Math.Min(area.Bottom - h - gap, top), w, h);
    }

    internal static Placement Capture(Form form)
    {
        var bounds = form.WindowState == FormWindowState.Normal ? form.Bounds : form.RestoreBounds;
        if (bounds.IsEmpty) bounds = form.Bounds;
        var screen = Screen.FromRectangle(bounds);
        var area = screen.WorkingArea;
        return new Placement(screen.DeviceName, bounds.Left - area.Left, bounds.Top - area.Top,
            bounds.Width, bounds.Height, area.Width, area.Height, form.WindowState == FormWindowState.Maximized);
    }

    static Rectangle Fit(Placement p, Rectangle area, int slot, bool missing)
    {
        int Horizontal(int x) => (int)Math.Round((double)x * area.Width / p.areaWidth);
        int Vertical(int y) => (int)Math.Round((double)y * area.Height / p.areaHeight);
        int offset = missing ? 26 * slot : 0;
        int minW = Math.Min(700, area.Width), minH = Math.Min(500, area.Height);
        int w = Math.Clamp(Horizontal(p.width), minW, Math.Max(minW, area.Width - offset));
        int h = Math.Clamp(Vertical(p.height), minH, Math.Max(minH, area.Height - offset));
        return new Rectangle(area.Left + Math.Clamp(Horizontal(p.x) + offset, 0, area.Width - w),
            area.Top + Math.Clamp(Vertical(p.y) + offset, 0, area.Height - h), w, h);
    }

    internal static void Apply(Form form, JsonElement element, int slot, bool smoke)
    {
        if (element.ValueKind == JsonValueKind.Null) return;
        var p = element.Deserialize<Placement>() ?? throw new InvalidOperationException();
        var display = Screen.AllScreens.FirstOrDefault(s => s.DeviceName == p.display);
        var area = (display ?? Screen.PrimaryScreen ?? Screen.AllScreens[0]).WorkingArea;
        var bounds = Fit(p, area, slot, display == null);
        if (smoke)
        {
            // Exercise the native calculations without showing a hidden test window.
            var negative = new Rectangle(-1600, -200, 1600, 900);
            var sample = new Placement("test", 120, 100, 1000, 600, 1600, 900, false);
            if (!area.Contains(bounds) || Fit(sample, negative, 1, false) != new Rectangle(-1480, -100, 1000, 600)
                || !negative.Contains(Fit(sample with { x = -3200, y = 5000, areaWidth = 800 }, negative, 4, true))
                || Fit(sample, new Rectangle(0, 0, 2400, 1350), 1, false) != new Rectangle(180, 150, 1500, 900))
                throw new InvalidOperationException();
            using var probe = new Form { StartPosition = FormStartPosition.Manual, ShowInTaskbar = false };
            Apply(probe, element, slot, false);
            if (probe.Bounds != bounds || probe.Visible)
                throw new InvalidOperationException();
            return;
        }
        form.WindowState = FormWindowState.Normal;
        form.MinimumSize = new Size(Math.Min(700, area.Width), Math.Min(500, area.Height));
        form.Bounds = bounds;
        if (p.maximized && display != null) form.WindowState = FormWindowState.Maximized;
    }
}
