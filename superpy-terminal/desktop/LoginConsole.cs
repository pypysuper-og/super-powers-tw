namespace SuperPyTerminal;

// The host receives only redacted lines over its private pipe. No WebView or file transport.
sealed class LoginConsole : RichTextBox
{
    int shown;
    public LoginConsole()
    {
        Dock = DockStyle.Fill;
        ReadOnly = true;
        DetectUrls = false;
        WordWrap = true;
        BorderStyle = BorderStyle.None;
        ScrollBars = RichTextBoxScrollBars.Vertical;
        AccessibleName = "本次 SuperPy 登入訊息";
        Font = new Font("Consolas", 10.5F);
    }

    internal void ResetLines()
    {
        Clear();
        ClearUndo();
        shown = 0;
    }

    internal void WriteLine(string message, string stream, Brand.Palette palette)
    {
        int anchor = SelectionStart, length = SelectionLength;
        if (shown >= 400)
        {
            int remove = Text.IndexOf('\n') + 1;
            Select(0, remove);
            SelectedText = "";
            anchor = Math.Max(0, anchor - remove);
        }
        else shown++;
        Select(TextLength, 0);
        SelectionColor = stream switch
        {
            "stderr" => palette.Warning, "stage" => palette.AccentText, _ => palette.Ink
        };
        SelectedText = (stream == "stage" ? "› " : "") + message + "\n";
        if (length > 0) Select(anchor, length);
        else ScrollToCaret();
        ClearUndo();
    }

    internal static Form History(string[][] lines, bool light)
    {
        var colors = Brand.Colors(light);
        var dialog = new ChromeForm
        {
            Text = "Super Powers　｜　本次登入紀錄",
            StartPosition = FormStartPosition.CenterParent, ShowInTaskbar = false,
            AutoScaleDimensions = new SizeF(96, 96), AutoScaleMode = AutoScaleMode.Dpi,
            ClientSize = new Size(720, 460), MinimumSize = new Size(390, 260),
            BackColor = colors.Background, ForeColor = colors.Ink, ContentSize = new Size(720, 460),
            Font = new Font("Microsoft JhengHei UI", 10F), KeyPreview = true
        };
        dialog.FrameTheme(light);
        dialog.Body.Padding = new Padding(16);
        var log = new LoginConsole { BackColor = colors.Field, ForeColor = colors.Ink };
        var inset = new Panel { Dock = DockStyle.Fill, BackColor = colors.Field, Padding = new Padding(10, 8, 8, 8) };
        inset.Controls.Add(log);
        dialog.Body.Controls.Add(inset);
        dialog.Body.Controls.Add(new Label
        {
            AutoSize = false, Height = 34, Dock = DockStyle.Top, ForeColor = colors.Muted,
            Text = "登入及選帳訊息　／　僅保留本次連線最近 400 行"
        });
        foreach (var line in lines)
            if (line.Length == 2) log.WriteLine(line[1], line[0], colors);
        dialog.Shown += (_, _) => { log.Select(0, 0); log.ScrollToCaret(); };
        dialog.KeyDown += (_, e) => { if (e.KeyCode == Keys.Escape) dialog.Close(); };
        return dialog;
    }
}
