using System.Drawing.Drawing2D;
using System.Globalization;
using System.Xml.Linq;

namespace SuperPyTerminal;

// The same two polygon assets are embedded in the host and served to WebView2.
// No external fonts, downloads or browser access on the credentials screen.
internal static class Brand
{
    internal readonly record struct Palette(Color Background, Color Field, Color Ink, Color Muted,
        Color Accent, Color AccentText, Color Warning, Color WarningFill, Color OnAccent);

    static Color Rgb(int c) => Color.FromArgb(255, Color.FromArgb(c));
    internal static Palette Colors(bool light) => light
        ? new(Rgb(0xf8fafc), Rgb(0xe6ebf1), Rgb(0x121925), Rgb(0x47576b), Rgb(0xd82b1d),
            Rgb(0xb72115), Rgb(0x875008), Rgb(0x985306), Color.White)
        : new(Rgb(0x0c1017), Rgb(0x1b2430), Rgb(0xf1f5fc), Rgb(0xb3bfd0), Rgb(0x00aaff),
            Rgb(0x63caff), Rgb(0xffc168), Rgb(0xffc168), Rgb(0x041323));

    static readonly GraphicsPath Mark = Read("mark.svg");
    static readonly GraphicsPath Type = Read("wordmark.svg");

    internal static void DrawMark(Graphics g, Rectangle bounds, Color color)
    {
        var state = g.Save();
        var source = Mark.GetBounds();
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TranslateTransform(bounds.X, bounds.Y);
        g.ScaleTransform(bounds.Width / source.Width, bounds.Height / source.Height);
        g.TranslateTransform(-source.X, -source.Y);
        using var brush = new SolidBrush(color);
        g.FillPath(brush, Mark);
        g.Restore(state);
    }

    // The authored paths only use absolute straight contours (M x y ... Z).
    static GraphicsPath Read(string name)
    {
        using var source = typeof(Brand).Assembly.GetManifestResourceStream(name)
            ?? throw new InvalidOperationException();
        var svg = XDocument.Load(source);
        var shape = new GraphicsPath(FillMode.Winding);
        foreach (var path in svg.Root!.Elements())
        {
            foreach (var contour in path.Attribute("d")!.Value.Split('Z', StringSplitOptions.RemoveEmptyEntries))
            {
                var numbers = contour.Trim().TrimStart('M').Split(' ', StringSplitOptions.RemoveEmptyEntries)
                    .Select(v => float.Parse(v, CultureInfo.InvariantCulture)).Chunk(2)
                    .Select(p => new PointF(p[0], p[1])).ToArray();
                shape.AddPolygon(numbers);
            }
        }
        return shape;
    }

    // Keep the full WinForms focus rectangle, tab order and hit target.
    internal static void DrawButton(Graphics g, Button button, Palette p, bool action = false)
    {
        var state = g.Save();
        float scale = button.DeviceDpi / 96f;
        int Px(int dip) => (int)MathF.Round(dip * scale, MidpointRounding.AwayFromZero);
        int w = button.ClientSize.Width, h = button.ClientSize.Height;
        int cut = Px(action ? 11 : 6);
        // WinForms paints a disabled caption in a fixed system gray, almost
        // black on the dark theme. Keep its disabled semantics and tab order.
        if (!button.Enabled)
        {
            using var face = new SolidBrush(button.BackColor);
            g.FillRectangle(face, button.ClientRectangle);
            TextRenderer.DrawText(g, button.Text, button.Font, button.ClientRectangle,
                button.ForeColor, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter |
                TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix);
        }
        // Sample pixel centres so the mask fully covers the first row and column.
        // Round the cut once, then mirror it against the actual client edges.
        g.PixelOffsetMode = PixelOffsetMode.Half;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using var surface = new SolidBrush(p.Background);
        g.FillPolygon(surface, new Point[] { new(0, 0), new(cut, 0), new(0, cut) });
        g.FillPolygon(surface, new Point[] { new(w, h), new(w - cut, h), new(w, h - cut) });
        if (action)
        {
            using var eye = new SolidBrush(Color.FromArgb(144, button.ForeColor));
            foreach (float side in new[] { 1f, -1f })
            {
                var transform = g.Save();
                g.TranslateTransform(side > 0 ? Px(18) : w - Px(18), h / 2f);
                g.ScaleTransform(side * scale, scale);
                g.FillPolygon(eye, new PointF[] { new(0, -7), new(4, -7), new(10, -1),
                    new(17, -1), new(17, 1), new(10, 1), new(4, 7), new(0, 7), new(6, 0) });
                g.Restore(transform);
            }
        }
        else if (button.BackColor == p.Accent || button.BackColor == p.WarningFill)
        {
            using var marker = new SolidBrush(button.ForeColor);
            int inset = Px(8), thickness = Px(2);
            g.FillRectangle(marker, inset, h - Px(3) - thickness, w - 2 * inset, thickness);
        }
        g.Restore(state);
    }

    // The right-hand four bars are the resting signature, not a percentage.
    // A soft leading edge and a longer wake wrap without a dark reset frame.
    static Color Mix(Color a, Color b, float t)
    {
        int Lerp(int x, int y) => (int)MathF.Round(x + (y - x) * t);
        return Color.FromArgb(Lerp(a.R, b.R), Lerp(a.G, b.G), Lerp(a.B, b.B));
    }

    internal static Color GaugeColor(Palette p, StartSignal signal, double? ms, int index)
    {
        Color rest = index < 10 ? p.Field : signal == StartSignal.Stopped ? p.Warning : p.Accent;
        if (signal is StartSignal.Rest or StartSignal.Stopped || ms == null) return rest;
        static float Smooth(float x)
        {
            x = Math.Clamp(x, 0, 1);
            return x * x * (3 - 2 * x);
        }
        bool once = signal == StartSignal.Change;
        float t = once ? Math.Min(1, (float)ms / StartPage.ChangeMs) : (float)(ms % 1160) / 1160;
        float head = once ? 14 * t * (1.6f - .6f * t) : 14 * t;
        float lag = head - index;
        if (!once && lag < -1.5f) lag += 14;
        if (!once && lag > 12.5f) lag -= 14;
        float beam = Smooth(1 - Math.Abs(lag) / (lag < 0 ? 1.5f : 5.5f));
        var color = Mix(Mix(p.Field, p.Accent, .06f + .94f * beam),
            p.AccentText, Smooth(1 - Math.Abs(lag) / 1.15f));
        float envelope = once ? Smooth(t / .15f) * Smooth((1 - t) / .3f) : 1;
        return Mix(rest, color, envelope);
    }

    internal static void Draw(Graphics g, Palette p, StartSignal signal, double? ms, bool logo)
    {
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.PixelOffsetMode = PixelOffsetMode.Half;
        if (logo) DrawLogo(g, p);
        using var rule = new Pen(p.Field, 1);
        g.DrawLine(rule, 36, 101, 592, 101);
        using var bar = new SolidBrush(p.Field);
        var points = new Point[4];
        for (int i = 0; i < 14; i++)
        {
            int x = 446 + i * 10;
            bar.Color = GaugeColor(p, signal, ms, i);
            points[0] = new(x, 104);
            points[1] = new(x + 4, 98);
            points[2] = new(x + 10, 98);
            points[3] = new(x + 6, 104);
            g.FillPolygon(bar, points);
        }
    }

    static void DrawLogo(Graphics g, Palette p)
    {
        using var accent = new SolidBrush(p.Accent);
        using var ink = new SolidBrush(p.Ink);
        using var muted = new SolidBrush(p.Muted);
        using var ticks = new SolidBrush(p.Field);
        g.FillPolygon(ticks, new Point[] { new(0, 0), new(446, 0), new(414, 101), new(0, 101) });
        g.FillPolygon(accent, new Point[] { new(445, 0), new(448, 0), new(416, 101), new(413, 101) });
        var state = g.Save();
        g.TranslateTransform(34, 23);
        g.ScaleTransform(1.25f, 1.25f);
        g.FillPath(accent, Mark);
        g.Restore(state);
        state = g.Save();
        using var word = new Matrix(.79f, 0, -.19f, .79f, 111, 31);
        g.MultiplyTransform(word);
        g.FillPath(ink, Type);
        g.Restore(state);
        using var tag = new Font("Segoe UI", 14, FontStyle.Bold | FontStyle.Italic, GraphicsUnit.Pixel);
        using var credit = new Font("Segoe UI", 13, FontStyle.Italic, GraphicsUnit.Pixel);
        g.DrawString("Trade like a boss", tag, muted, 103, 60);
        g.DrawString("feat. SuperPy", credit, muted, 324, 61);
    }
}
