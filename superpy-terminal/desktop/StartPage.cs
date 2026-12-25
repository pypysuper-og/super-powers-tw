using System.Diagnostics;
using System.Runtime.InteropServices;

namespace SuperPyTerminal;

internal enum StartSignal { Rest, Change, Working, Stopped }

// Only the login controls are composited. The live WebView is a sibling.
internal sealed class StartPage : Panel
{
    readonly System.Windows.Forms.Timer timer = new() { Interval = 25 };
    readonly Stopwatch elapsed = new();
    internal const int ChangeMs = 400;
    float scale = 1;

    internal StartSignal Signal { get; private set; }
    internal bool Animating => timer.Enabled;
    internal static bool MotionAllowed => !SystemInformation.HighContrast &&
        SystemParametersInfo(0x1042, 0, out int enabled, 0) && enabled != 0; // SPI_GETCLIENTAREAANIMATION

    internal StartPage()
    {
        timer.Tick += (_, _) =>
        {
            if (Signal == StartSignal.Change && elapsed.ElapsedMilliseconds >= ChangeMs)
                SetSignal(StartSignal.Rest);
            else
                RedrawGauge();
        };
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var p = base.CreateParams;
            p.ExStyle |= 0x02000000; // WS_EX_COMPOSITED
            return p;
        }
    }

    internal void PaintHeader(PaintEventArgs e, float factor, Brand.Palette palette)
    {
        scale = factor;
        var g = e.Graphics;
        var state = g.Save();
        g.TranslateTransform(AutoScrollPosition.X, AutoScrollPosition.Y);
        g.ScaleTransform(scale, scale);
        Brand.Draw(g, palette, Signal, Animating ? elapsed.Elapsed.TotalMilliseconds : null,
            logo: !GaugeBounds().Contains(e.ClipRectangle));
        g.Restore(state);
    }

    Rectangle GaugeBounds()
    {
        var band = Rectangle.Ceiling(new RectangleF(444 * scale, 96 * scale, 144 * scale, 10 * scale));
        band.Offset(AutoScrollPosition);
        return band;
    }

    void RedrawGauge()
    {
        // Keep the console, caret, account list and logo out of the animation loop.
        var band = GaugeBounds();
        if (ClientRectangle.IntersectsWith(band)) Invalidate(band);
    }

    internal void SetSignal(StartSignal signal)
    {
        Signal = signal;
        elapsed.Reset();
        RefreshMotion();
    }

    internal void RefreshMotion()
    {
        if (IsDisposed || Disposing) return;
        bool run = Signal is StartSignal.Working or StartSignal.Change &&
            IsHandleCreated && Visible && FindForm()?.WindowState != FormWindowState.Minimized && MotionAllowed;
        if (run) elapsed.Start();
        else
        {
            elapsed.Stop();
            if (Signal == StartSignal.Change) Signal = StartSignal.Rest;
        }
        timer.Enabled = run;
        RedrawGauge();
    }

    protected override void OnVisibleChanged(EventArgs e)
    {
        base.OnVisibleChanged(e);
        RefreshMotion();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) timer.Dispose();
        base.Dispose(disposing);
    }

    [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW")]
    static extern bool SystemParametersInfo(uint action, uint param, out int result, uint flags);
}
