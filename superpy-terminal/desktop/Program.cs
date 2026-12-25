using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace SuperPyTerminal;

static class Program
{
    internal static readonly string Root = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", ".."));
    [STAThread]
    static int Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        if (args is ["--check-runtime"])
        {
            // No profile, engine, login or user window during setup.
            try
            {
                var version = CoreWebView2Environment.GetAvailableBrowserVersionString();
                return string.IsNullOrWhiteSpace(version) ? 3 : 0;
            }
            catch (WebView2RuntimeNotFoundException) { return 3; }
            catch { return 4; }
        }
        if (args.Length == 0)
        {
            // The shortcut and both CMD files resolve the same prepared Python.
            // Exit before any rebuild. The Python owner starts this host with --host.
            try
            {
                if (!File.Exists(Path.Combine(Root, "Start-Desktop.cmd"))) throw new FileNotFoundException();
                var setup = new ProcessStartInfo
                {
                    FileName = Path.Combine(Environment.SystemDirectory, "cmd.exe"),
                    Arguments = @"/d /c .\Start-Desktop.cmd",
                    WorkingDirectory = Root,
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                using var process = Process.Start(setup);
                return process == null ? 1 : 0;
            }
            catch
            {
                MessageBox.Show("請從完整的專案目錄開啟 Start-Desktop.cmd。", "Super Powers",
                    MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return 1;
            }
        }
        if (args is ["--smoke"])
        {
            // Development-only offline probe. Never run setup or download tools.
            try
            {
                string python = Path.Combine(Root, ".venv", "Scripts", "pythonw.exe");
                var start = new ProcessStartInfo
                {
                    FileName = python,
                    UseShellExecute = false,
                    WorkingDirectory = Root,
                    CreateNoWindow = true
                };
                if (!File.Exists(python))
                {
                    start.FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "pyw.exe");
                    start.ArgumentList.Add("-3.13");
                }
                foreach (string arg in new[] { "-B", "-E", "-s", "-m", "terminal.desktop" }) start.ArgumentList.Add(arg);
                start.ArgumentList.Add("--smoke");
                if (!File.Exists(Path.Combine(Root, "terminal", "desktop.py"))) throw new FileNotFoundException();
                using var owner = Process.Start(start);
                if (owner == null) return 1;
                owner.WaitForExit();
                return owner.ExitCode;
            }
            catch { return 1; }
        }
        if (args is not ["--host"] || !Console.IsInputRedirected || !Console.IsOutputRedirected) return 2;
        using var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
        using var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        try
        {
            var first = JsonSerializer.Deserialize<JsonElement>(input.ReadLine() ?? "");
            if (first.GetProperty("stage").GetString() != "start") return 2;
            using var shell = new TerminalForm(input, output, first);
            Application.Run(shell);
            return shell.ExitCode;
        }
        catch
        {
            return 1;
        }
    }
}

sealed class TerminalForm : ChromeForm
{
    bool light, live;
    string desktopAccess = "";
    Brand.Palette Palette => Brand.Colors(light);
    Color Background => Palette.Background;
    Color Field => Palette.Field;
    Color TextColor => Palette.Ink;
    Color Subtle => Palette.Muted;
    Color Accent => Palette.Accent;
    Color Amber => Palette.Warning;
    readonly Button darkTheme = new(), lightTheme = new();
    readonly Button demoMode = new(), paperMode = new(), brokerMode = new();
    readonly List<Label> featureLabels = new();
    readonly StreamReader input;
    readonly StreamWriter output;
    readonly bool smoke;
    readonly StartPage start = new() { Dock = DockStyle.Fill, AutoScroll = true };
    readonly TextBox uid = new(), password = new();
    readonly Label modeLabel, phase = new(), phaseHelp = new(), status = new();
    readonly Panel logArea = new() { Padding = new Padding(10, 8, 8, 8) };
    readonly LoginConsole transcript = new();
    Form? history;
    readonly Button dismiss = new();
    readonly ComboBox accounts = new() { DropDownStyle = ComboBoxStyle.DropDownList };
    readonly CheckBox consent = new();
    readonly Button submit = new(), confirmAccount = new();
    readonly Label modeSummary = new(), activity = new(), warning = new();
    readonly List<Control> fields = new();
    readonly List<Control> demoInfo = new();
    string mode = "demo";
    bool sent, loading, denied;
    TaskCompletionSource<string>? probeBackup;
    WebView2? view;
    bool complete;
    readonly bool attached;
    bool closeRequested;
    int slot;
    int flashIndex;
    string page = "desk", code = "", environment = "", nativeTitle = "";
    bool? wasMinimized;
    public int ExitCode { get; private set; } = 0;
    protected override bool ShowWithoutActivation => smoke;

    public TerminalForm(StreamReader input, StreamWriter output, JsonElement first)
    {
        SuspendLayout();
        this.input = input;
        this.output = output;
        smoke = first.GetProperty("smoke").GetBoolean();
        attached = first.TryGetProperty("attached", out var extra) && extra.GetBoolean();
        light = first.GetProperty("theme").GetString() == "light";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Text = "Super Powers　｜　選擇啟動模式";
        Font = new Font("Microsoft JhengHei UI", 10F);
        BackColor = Background;
        ForeColor = TextColor;
        AutoScaleDimensions = new SizeF(96F, 96F);
        AutoScaleMode = AutoScaleMode.Dpi;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = ContentSize = new Size(628, 580);
        if (!attached || smoke) Opacity = 0;
        if (smoke)
        {
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            Location = new Point(-12000, -12000);
        }
        Body.Controls.Add(start);
        start.Paint += (_, e) => start.PaintHeader(e, darkTheme.Width / 70f, Palette);
        ButtonAt(darkTheme, "電光藍", 446, 37, 70, 33);
        ButtonAt(lightTheme, "競速紅", 522, 37, 70, 33);
        darkTheme.AccessibleName = "暗色 · 電光藍";
        lightTheme.AccessibleName = "亮色 · 競速紅";
        darkTheme.Click += (_, _) => ApplyTheme(false);
        lightTheme.Click += (_, _) => ApplyTheme(true);
        modeLabel = LabelAt("啟動模式", 36, 135, 100, 28);
        ButtonAt(demoMode, "離線模擬", 138, 124, 136, 42);
        ButtonAt(paperMode, "正式行情＋模擬", 282, 124, 166, 42);
        ButtonAt(brokerMode, "券商實單", 456, 124, 136, 42);
        demoMode.AccessibleDescription = "合成行情，本機模擬，免登入";
        paperMode.AccessibleDescription = "登入 SuperPy 正式行情，委託只在本機模擬";
        brokerMode.AccessibleDescription = "登入 SuperPy 並選擇實單帳號，委託會送到券商";
        demoMode.Click += (_, _) => SelectMode(demoMode);
        paperMode.Click += (_, _) => SelectMode(paperMode);
        brokerMode.Click += (_, _) => SelectMode(brokerMode);
        Place(modeSummary, 36, 185, 556, 28);
        modeSummary.Font = new Font(Font.FontFamily, 11F, FontStyle.Bold);
        Place(warning, 36, 216, 556, 53);
        int y = 281;
        foreach (var pair in new[]{("閃電下單","左鍵掛單，右鍵依張數刪減。按 Home 回到現價。"),
            ("看盤工作區","從面板庫加入圖表，按右鍵調整 K 線指標。"),
            ("訊號回放","逐筆回看 Steamer 觸發前後的成交與五檔。")})
        {
            var key = LabelAt(pair.Item1, 36, y, 102, 33);
            key.Font = new Font(Font.FontFamily, 10F, FontStyle.Bold);
            featureLabels.Add(key);
            demoInfo.Add(key);
            demoInfo.Add(LabelAt(pair.Item2, 138, y, 455, 45));
            y += 54;
        }
        fields.Add(LabelAt("身分證字號", 36, 276, 230, 23));
        fields.Add(LabelAt("登入密碼", 322, 276, 220, 23));
        FieldAt(uid, 36, 300, 270, true);
        FieldAt(password, 322, 300, 270, true);
        Place(consent, 36, 342, 556, 35);
        fields.Add(consent);
        fields.Add(LabelAt("進入工作台後，在「管理自選股」搜尋代號或名稱。\r\n下次開啟時會自動載入已儲存的自選股。", 36, 389, 556, 52));
        Place(activity, 36, 450, 556, 48);
        Place(phase, 36, 122, 556, 27);
        phase.Font = new Font(Font.FontFamily, 11F, FontStyle.Bold);
        Place(phaseHelp, 36, 152, 556, 26);
        Place(logArea, 36, 184, 556, 225);
        logArea.Controls.Add(transcript);
        Place(status, 36, 421, 556, 30);
        Place(accounts, 36, 456, 556, 37);
        accounts.AccessibleName = "請選擇本次使用的證券帳號";
        ButtonAt(dismiss, "關閉", 36, 505, 556, 46);
        dismiss.Click += (_, _) => Close();
        dismiss.Visible = phase.Visible = phaseHelp.Visible = status.Visible = logArea.Visible = false;
        accounts.FlatStyle = FlatStyle.Flat;
        accounts.DrawMode = DrawMode.OwnerDrawFixed;
        accounts.ItemHeight = 25;
        accounts.DrawItem += (_, e) =>
        {
            bool active = e.Index >= 0 && e.State.HasFlag(DrawItemState.Selected) && accounts.DroppedDown;
            using var fill = new SolidBrush(active ? Accent : Field);
            e.Graphics.FillRectangle(fill, e.Bounds);
            var inset = Rectangle.Inflate(e.Bounds, -6, 0);
            var label = e.Index >= 0 ? accounts.GetItemText(accounts.Items[e.Index]) : "請選擇證券帳號";
            TextRenderer.DrawText(e.Graphics, label, accounts.Font, inset,
                active ? Palette.OnAccent : e.Index < 0 ? Subtle : TextColor,
                TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis);
            if (e.Index >= 0) e.DrawFocusRectangle();
        };
        accounts.Font = new Font(Font.FontFamily, 12);
        accounts.Visible = false;
        ButtonAt(submit, "進入工作台", 36, 505, 556, 46);
        ButtonAt(confirmAccount, "確認帳號並訂閱加值行情", 36, 505, 556, 46);
        confirmAccount.Visible = false;
        confirmAccount.Enabled = false;
        accounts.SelectedIndexChanged += (_, _) =>
        {
            confirmAccount.Enabled = accounts.SelectedIndex >= 0;
            PaintOption(confirmAccount, confirmAccount.Enabled, live);
        };
        submit.Click += (_, _) => BeginSession();
        confirmAccount.Click += (_, _) =>
        {
            if (accounts.SelectedIndex < 0 || !confirmAccount.Enabled) return;
            BeginAccountCheck();
            Send(new { action = "select", index = accounts.SelectedIndex });
        };
        SelectMode(demoMode);
        if (attached)
        {
            mode = first.GetProperty("source").GetString()!;
            live = first.GetProperty("live").GetBoolean();
            if (mode is not ("demo" or "superpy-readonly") || (smoke && mode != "demo") || (live && mode != "superpy-readonly"))
                throw new InvalidOperationException();
            sent = true;
            start.Visible = false;
            Text = "Super Powers　｜　連接共用引擎";
            flashIndex = first.GetProperty("flashIndex").GetInt32();
            slot = first.GetProperty("slot").GetInt32();
            if (flashIndex > 0)
            {
                page = "flash";
                Text = $"閃電下單 {flashIndex}　｜　連接共用引擎";
            }
            // Set the final size before the first paint, including while WebView2 starts.
            Load += (_, _) => PlaceNewWindow();
        }
        ResumeLayout(true);
        Load += (_, _) =>
        {
            if (attached) return;
            var area = Screen.FromControl(this).WorkingArea;
            if (Height > area.Height) Height = area.Height;
            if (Width > area.Width) Width = area.Width;
            if (!smoke) CenterToScreen();
        };
        Shown += (_, _) =>
        {
            _ = Task.Run(ReadMessages);
            if (!attached)
            {
                if (smoke) _ = ProbeStart();
                else
                {
                    ComposeFirstFrame();
                    Opacity = 1;
                }
            }
        };
        Resize += (_, _) =>
        {
            if (start.Signal != StartSignal.Rest) start.RefreshMotion();
            if (Navigator != null && wasMinimized != (WindowState == FormWindowState.Minimized))
                ReportCaption();
        };
        FormClosing += (_, e) =>
        {
            // A shell group close can arrive as a direct WM_CLOSE. It follows
            // the same owner decision as Alt+F4 and the title bar close button.
            if (complete || e.CloseReason == CloseReason.WindowsShutDown) return;
            if (!loading && !attached)
            {
                if (dismiss.Visible) return;
                e.Cancel = !smoke && !ExitConfirmation.Ask(this, false, false, false, null, light: light);
                return;
            }
            e.Cancel = true;
            if (!closeRequested)
            {
                closeRequested = true;
                Send(new { action = "close_request" });
            }
        };
        FormClosed += (_, _) =>
        {
            start.SetSignal(StartSignal.Rest);
            ClearCredentials();
            if (!complete) Send(new { action = "closed" });
        };
    }

    protected override void WndProc(ref Message m)
    {
        base.WndProc(ref m);
        if (m.Msg == 0x001A) start?.RefreshMotion(); // WM_SETTINGCHANGE
    }

    void Place(Control c, int x, int y, int w, int h)
    {
        c.SetBounds(x, y, w, h);
        start.Controls.Add(c);
    }
    Label LabelAt(string text, int x, int y, int w, int h)
    {
        var c = new Label { Text = text, ForeColor = Subtle };
        Place(c, x, y, w, h);
        return c;
    }
    void FieldAt(TextBox c, int x, int y, int w, bool secret)
    {
        c.BackColor = Field;
        c.ForeColor = TextColor;
        c.Font = new Font(secret ? "Segoe UI" : "Bahnschrift", 13);
        c.UseSystemPasswordChar = secret;
        c.MaxLength = 128;
        c.BorderStyle = BorderStyle.FixedSingle;
        Place(c, x, y, w, 32);
        fields.Add(c);
    }
    void ButtonAt(Button b, string text, int x, int y, int w, int h)
    {
        b.FlatStyle = FlatStyle.Flat;
        b.FlatAppearance.BorderSize = 0;
        b.Text = text;
        b.BackColor = Accent;
        b.ForeColor = Palette.OnAccent;
        b.Cursor = Cursors.Hand;
        b.Font = new Font(Font.FontFamily, 10.5F, FontStyle.Bold);
        b.Paint += (_, e) => Brand.DrawButton(e.Graphics, b, Palette, b == submit || b == confirmAccount || b == dismiss);
        Place(b, x, y, w, h);
    }
    void ClearCredentials()
    {
        uid.Clear(); uid.ClearUndo();
        password.Clear(); password.ClearUndo();
        consent.Checked = false;
    }
    void PaintOption(Button b, bool selected, bool danger = false)
    {
        b.UseVisualStyleBackColor = false;
        b.BackColor = selected ? (danger ? Palette.WarningFill : Accent) : Field;
        b.ForeColor = selected ? Palette.OnAccent : Subtle;
        b.FlatAppearance.BorderSize = 0;
    }
    void ApplyTheme(bool useLight)
    {
        bool changed = light != useLight;
        light = useLight;
        FrameTheme(light);
        BackColor = start.BackColor = Background;
        ForeColor = TextColor;
        foreach (Control control in start.Controls)
        {
            if (control is Label) control.ForeColor = Subtle;
            if (control is TextBox or ComboBox or RichTextBox)
            {
                control.BackColor = Field;
                control.ForeColor = TextColor;
            }
        }
        foreach (var key in featureLabels) key.ForeColor = Palette.AccentText;
        PaintOption(darkTheme, !light);
        PaintOption(lightTheme, light);
        PaintOption(demoMode, mode == "demo");
        PaintOption(paperMode, mode == "superpy-readonly" && !live);
        PaintOption(brokerMode, live, true);
        PaintOption(submit, true, live);
        PaintOption(confirmAccount, confirmAccount.Enabled, live);
        logArea.BackColor = transcript.BackColor = Field;
        transcript.ForeColor = TextColor;
        PaintOption(dismiss, true);
        phase.ForeColor = live ? Amber : Palette.AccentText;
        status.ForeColor = TextColor;
        modeSummary.ForeColor = live ? Amber : TextColor;
        activity.ForeColor = live ? Amber : Palette.AccentText;
        warning.ForeColor = live ? Amber : Subtle;
        consent.ForeColor = live ? Amber : TextColor;
        if (changed && !sent) start.SetSignal(StartSignal.Change);
        start.Invalidate();
    }
    void SelectMode(Button choice)
    {
        if (sent) return;
        bool offline = choice == demoMode;
        bool changed = offline != (mode == "demo") || live != (choice == brokerMode);
        if (offline || mode == "demo") ClearCredentials();
        mode = offline ? "demo" : "superpy-readonly";
        live = choice == brokerMode;
        consent.Checked = false;
        foreach (Control control in fields) control.Visible = !offline;
        foreach (Control control in demoInfo) control.Visible = offline;
        modeSummary.Text = offline ? "合成行情　／　本機模擬" :
            live ? "SuperPy 正式行情　／　券商實單" : "SuperPy 正式行情　／　本機模擬";
        warning.Text = offline ? "免登入。使用 20 檔合成行情練習看盤與下單。\r\n委託只在本機模擬撮合，不會送到券商。" :
            live ? "登入後請選擇並核對證券帳號。\r\n委託會送到券商，成交後會產生實際交割義務。" :
            "登入後請選擇證券帳號，訂閱正式加值行情。\r\n委託、成交與庫存只在本機模擬，不會送到券商。";
        consent.Text = live ? "我確認登入正式環境，並使用所選帳號送出實單" : "我確認登入正式環境，僅使用加值行情";
        activity.Text = offline ? "要接收真實行情，可選「正式行情＋模擬」或「券商實單」。" : "工作台不儲存帳密。請保護 SDK 的本機紀錄。";
        submit.Text = offline ? "開啟離線模擬" : live ? "登入正式環境，選擇實單帳號" : "登入正式行情，使用本機模擬";
        confirmAccount.Text = live ? "確認帳號並啟用券商實單" : "確認帳號並訂閱加值行情";
        ApplyTheme(light);
        if (changed) start.SetSignal(StartSignal.Change);
    }
    void BeginSession()
    {
        if (sent || (smoke && mode != "demo")) return;
        if (mode != "demo")
        {
            if (string.IsNullOrWhiteSpace(uid.Text) || password.TextLength == 0 || !consent.Checked)
            {
                activity.Text = "請填寫登入資料，並確認所選的環境。";
                return;
            }
        }
        sent = true;
        if (mode != "demo") ShowLogin(true);
        else
        {
            demoMode.Enabled = paperMode.Enabled = brokerMode.Enabled = false;
            darkTheme.Enabled = lightTheme.Enabled = false;
            submit.Enabled = false;
            activity.Text = "正在準備工作台…";
            start.SetSignal(StartSignal.Working);
        }
        Send(new { action = "start", source = mode, execution = live ? "broker" : "paper",
            consent = consent.Checked, theme = light ? "light" : "dark" });
    }

    void Send(object obj)
    {
        try { output.WriteLine(JsonSerializer.Serialize(obj)); }
        catch (IOException) { if (!IsDisposed && !Disposing) BeginInvoke(OwnerGone); }
    }
    void OwnerGone() { complete = true; Close(); }
    void ReadMessages()
    {
        try
        {
            while (input.ReadLine() is string line)
            {
                var msg = JsonSerializer.Deserialize<JsonElement>(line);
                BeginInvoke(() => HandleMessage(msg));
            }
        }
        catch (Exception) { }
        finally
        {
            if (!IsDisposed && IsHandleCreated)
            {
                try { BeginInvoke(OwnerGone); }
                catch (InvalidOperationException) { }
            }
        }
    }
    void ShowLogin(bool visible)
    {
        start.SetSignal(visible ? StartSignal.Working : StartSignal.Rest);
        start.SuspendLayout();
        foreach (Control control in fields) control.Visible = false;
        modeLabel.Visible = demoMode.Visible = paperMode.Visible = brokerMode.Visible =
            modeSummary.Visible = warning.Visible = activity.Visible = submit.Visible =
            darkTheme.Visible = lightTheme.Visible = !visible;
        phase.Visible = phaseHelp.Visible = status.Visible = logArea.Visible = visible;
        Text = visible ? "Super Powers　｜　登入 SuperPy" : "Super Powers　｜　選擇啟動模式";
        accounts.Visible = confirmAccount.Visible = dismiss.Visible = false;
        phase.Text = "登入 SuperPy　／　" + (live ? "券商實單" : "本機模擬");
        phaseHelp.Text = "以下為本次登入的即時訊息，已遮蔽機敏資料。";
        status.Text = "準備登入…";
        transcript.ResetLines();
        start.AutoScrollPosition = Point.Empty;
        if (visible) FitTranscript(submit.Bottom);
        start.ResumeLayout(true);
    }
    void FitTranscript(int bottom)
    {
        status.Top = bottom - status.Height;
        logArea.Height = Math.Max(1, status.Top - logArea.Top - LogicalToDeviceUnits(12));
        transcript.ScrollToCaret();
    }
    void AppendLogin(string message, string stream)
    {
        if (stream == "stage") status.Text = message;
        transcript.WriteLine(message, stream, Palette);
    }
    void BeginAccountCheck()
    {
        start.SetSignal(StartSignal.Working);
        confirmAccount.Enabled = false;
        accounts.Visible = confirmAccount.Visible = false;
        FitTranscript(submit.Bottom);
        Text = "Super Powers　｜　核對證券帳號";
        phase.Text = "核對證券帳號　／　" + (live ? "券商實單" : "本機模擬");
        phaseHelp.Text = "正在設定帳號與補檔，完成核對後會自動進入工作台。";
        AppendLogin("已選擇 " + accounts.Text, "stage");
    }
    void SelectAccount(string[] labels)
    {
        start.SetSignal(StartSignal.Rest);
        ClearCredentials();
        Text = "Super Powers　｜　選擇證券帳號";
        phase.Text = "選擇證券帳號　／　" + (live ? "券商實單" : "本機模擬");
        phaseHelp.Text = live ? "請核對分公司與帳號末碼。所有視窗會共用這個實單帳號。" :
            "選擇後會載入帳務與委託模組並補檔，委託只在本機模擬。";
        accounts.Items.Clear();
        accounts.Items.AddRange(labels);
        accounts.SelectedIndex = -1;
        confirmAccount.Enabled = false;
        FitTranscript(accounts.Top - LogicalToDeviceUnits(5));
        accounts.Visible = confirmAccount.Visible = true;
        submit.Visible = false;
        status.Text = "請從下方清單選擇證券帳號。";
        accounts.Focus();
    }
    void ShowLoginFailure(string message)
    {
        start.SetSignal(StartSignal.Stopped);
        Text = "Super Powers　｜　登入未完成";
        phase.Text = "登入未完成";
        phase.ForeColor = Palette.Warning;
        phaseHelp.Text = "可捲動查看本次登入訊息，關閉視窗後會清除紀錄。";
        accounts.Visible = confirmAccount.Visible = false;
        FitTranscript(dismiss.Top - LogicalToDeviceUnits(8));
        AppendLogin(message, "stderr");
        status.Text = "登入已停止，請查看上方訊息。";
        dismiss.Visible = true;
        dismiss.Focus();
    }
    void Fail(string message)
    {
        ClearCredentials();
        ExitCode = 1;
        if (!smoke && !loading && !attached && transcript.Visible)
        {
            ShowLoginFailure(message);
            return;
        }
        complete = true;
        start.SetSignal(StartSignal.Stopped);
        if (!smoke) MessageBox.Show(this, message, "Super Powers", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        else Send(new { action = "failed", diagnostic = message });
        Close();
    }
    async void HandleMessage(JsonElement msg)
    {
        if (IsDisposed || Disposing) return;
        try
        {
            switch (msg.GetProperty("stage").GetString())
            {
                case "close": complete = true; Close(); break;
                case "grant":
                    if (!smoke) GrantForeground(msg.GetProperty("pid").GetInt32());
                    break;
                case "windows" when Navigator != null:
                    UpdateWindows(msg);
                    break;
                case "activate" when Navigator != null:
                    if (!smoke && !closeRequested)
                    {
                        Reveal();
                        view?.Focus();
                    }
                    break;
                case "capture":
                    Send(new
                    {
                        action = "placement",
                        nonce = msg.GetProperty("nonce").GetString(),
                        placement = loading && view?.CoreWebView2 != null ? WindowLayout.Capture(this) : null
                    });
                    break;
                case "place":
                    WindowLayout.Apply(this, msg.GetProperty("placement"), slot, smoke);
                    break;
                case "exercise_close" when smoke:
                    if (msg.TryGetProperty("group", out var group) && group.GetBoolean())
                    {
                        var close = Message.Create(Handle, 0x0010, IntPtr.Zero, IntPtr.Zero);
                        WndProc(ref close);
                    }
                    else Close();
                    break;
                case "login_log" when loading && mode != "demo" && flashIndex == 0:
                    if (history is { IsDisposed: false }) history.Activate();
                    else
                    {
                        var lines = msg.GetProperty("lines").Deserialize<string[][]>()!;
                        history = LoginConsole.History(lines, msg.GetProperty("theme").GetString() == "light");
                        history.Show(this);
                    }
                    break;
                case "notice":
                    if (!smoke) MessageBox.Show(this, msg.GetProperty("message").GetString(), "Super Powers");
                    break;
                case "confirm_exit":
                    closeRequested = true;
                    var nonce = msg.GetProperty("nonce").GetString();
                    var yes = ExitConfirmation.Ask(this, true, mode != "demo", smoke, Evidence("exit-confirmation"), smoke && msg.GetProperty("testYes").GetBoolean(), msg.GetProperty("theme").GetString() == "light", live);
                    Send(new { action = "exit_choice", nonce, accept = yes });
                    break;
                case "exiting":
                    Enabled = false;
                    Caption("", "", "", false);
                    Text = "Super Powers　｜　正在關閉共用引擎…";
                    break;
                case "logout_warning":
                    if (!smoke) MessageBox.Show(this, "關閉時無法確認行情取消訂閱或登出是否完成。請核對券商連線。退出時未主動刪單或改單。", "Super Powers", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    Send(new { action = "acknowledged" });
                    break;
                case "resume":
                    closeRequested = false;
                    view?.Focus();
                    if (smoke) await CheckResume();
                    break;
                case "console":
                    if (!loading && !attached && transcript.Visible)
                        AppendLogin(msg.GetProperty("message").GetString()!, msg.GetProperty("stream").GetString()!);
                    break;
                case "progress":
                    string text = msg.GetProperty("message").GetString()!;
                    if (transcript.Visible) AppendLogin(text, "stage");
                    else activity.Text = text;
                    break;
                case "credentials":
                    if (attached || smoke || mode == "demo" || !sent || !consent.Checked) throw new InvalidOperationException();
                    Send(new { action = "credentials", uid = uid.Text, password = password.Text });
                    ClearCredentials();
                    break;
                case "accounts":
                    if (attached || smoke || mode == "demo") throw new InvalidOperationException();
                    SelectAccount(msg.GetProperty("labels").Deserialize<string[]>()!);
                    break;
                case "error": Fail(msg.GetProperty("message").GetString()!); break;
                case "ready":
                    if (loading || mode != msg.GetProperty("source").GetString()) throw new InvalidOperationException();
                    if (live != msg.GetProperty("live").GetBoolean()) throw new InvalidOperationException();
                    desktopAccess = msg.GetProperty("access").GetString()!;
                    if ((live || smoke) && !Regex.IsMatch(desktopAccess, "^[a-zA-Z0-9_-]{43}$"))
                        throw new InvalidOperationException();
                    loading = true;
                    slot = msg.GetProperty("slot").GetInt32();
                    if (attached && !smoke && WindowState != FormWindowState.Minimized) Reveal();
                    await OpenBoard(new Uri(msg.GetProperty("url").GetString()!), msg.GetProperty("label").GetString()!,
                        msg.GetProperty("placement"));
                    break;
                default: throw new InvalidOperationException();
            }
        }
        catch (Exception)
        {
            if (!IsDisposed) Fail("無法開啟視窗。請檢查 Microsoft Edge WebView2 執行階段與工作台檔案。");
        }
    }
    static bool LocalPage(Uri home, string address)
    {
        return Uri.TryCreate(address, UriKind.Absolute, out var uri) && uri.Scheme == home.Scheme &&
            uri.Host == home.Host && uri.Port == home.Port && uri.UserInfo == "";
    }
    async Task OpenBoard(Uri home, string label, JsonElement placement)
    {
        if (home.Scheme != "http" || home.Host != "127.0.0.1" || home.AbsolutePath != "/" ||
            home.Port <= 0 || home.UserInfo != "" || home.Query != "" || home.Fragment != "")
            throw new InvalidOperationException();
        ClearCredentials();
        string envName = mode == "demo" ? "合成行情" : "SuperPy 正式 · 加值";
        string execution = live ? "券商實單" : "本機模擬";
        environment = envName + (label.Length == 0 ? "" : "　｜　" + label) + "　｜　" + execution;
        nativeTitle = $"Super Powers　｜　視窗 {slot}　｜　" + environment;
        Text = nativeTitle;
        if (attached) EnableSwitcher();
        if (transcript.Visible) AppendLogin("正在載入桌面視窗…", "stage");
        else activity.Text = "正在載入桌面視窗…";
        view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Background, AllowExternalDrop = false };
        Body.Controls.Add(view);
        string profile = smoke
            ? Path.Combine(Environment.GetEnvironmentVariable("TEST_OUTPUT") ?? Path.GetTempPath(), "super-powers-webview-smoke")
            : Path.Combine(Program.Root, ".runtime", "webview-v3");
        var env = await CoreWebView2Environment.CreateAsync(null, profile);
        if (IsDisposed) return;
        await view.EnsureCoreWebView2Async(env);
        if (IsDisposed) return;
        var core = view.CoreWebView2;
        core.DocumentTitleChanged += (_, _) => ReadPageTitle(core.DocumentTitle);
        view.KeyDown += (_, args) =>
        {
            if (Navigator?.Shortcut(args.KeyData) == true) args.SuppressKeyPress = true;
        };
        var settings = core.Settings;
        settings.AreDevToolsEnabled = false;
        settings.AreDefaultContextMenusEnabled = false;
        settings.AreBrowserAcceleratorKeysEnabled = false;
        settings.AreHostObjectsAllowed = false;
        settings.IsWebMessageEnabled = false;
        settings.IsGeneralAutofillEnabled = false;
        settings.IsPasswordAutosaveEnabled = false;
        settings.IsStatusBarEnabled = false;
        settings.IsBuiltInErrorPageEnabled = false;
        core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
        core.NavigationStarting += (_, e) =>
        {
            e.Cancel = !string.Equals(e.Uri, home.AbsoluteUri, StringComparison.Ordinal);
            if (smoke && e.Cancel) denied = true;
        };
        core.FrameNavigationStarting += (_, e) => e.Cancel = true;
        core.NewWindowRequested += (_, e) => e.Handled = true;
        core.WindowCloseRequested += (_, _) => Close();
        core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += (_, e) =>
        {
            var uri = e.Request.Uri;
            if (LocalPage(home, uri))
            {
                if (desktopAccess.Length != 0) e.Request.Headers.SetHeader("X-Desktop-Access", desktopAccess);
            }
            else if (!uri.StartsWith("blob:" + home.AbsoluteUri, StringComparison.Ordinal))
                e.Response = env.CreateWebResourceResponse(Stream.Null, 403, "Blocked", "");
        };
        core.DownloadStarting += async (_, e) =>
        {
            e.Cancel = true;
            if (!e.DownloadOperation.Uri.StartsWith("blob:" + home.AbsoluteUri, StringComparison.Ordinal)) return;
            string ext = Path.GetExtension(e.ResultFilePath).ToLowerInvariant();
            if (ext != ".csv" && (ext != ".spbackup" || flashIndex > 0)) return;
            // Leave WebView2's callback before entering a WinForms modal message loop.
            using var deferral = e.GetDeferral();
            await Task.Yield();
            if (IsDisposed || Disposing || !LocalPage(home, core.Source)) return;
            string path;
            if (!smoke)
            {
                using var picker = new SaveFileDialog
                {
                    Filter = ext == ".csv" ? "CSV 檔案 (*.csv)|*.csv" : "Super Powers 換機檔 (*.spbackup)|*.spbackup",
                    DefaultExt = ext[1..],
                    AddExtension = true,
                    FileName = Path.GetFileName(e.ResultFilePath),
                    OverwritePrompt = true
                };
                if (picker.ShowDialog(this) != DialogResult.OK || IsDisposed || Disposing) return;
                path = picker.FileName;
            }
            else
            {
                // Use only the isolated smoke owner's temporary directory.
                string? db = Environment.GetEnvironmentVariable("TERMINAL_WORKSPACE_DB");
                if (ext != ".spbackup" || live || mode != "demo" || probeBackup is not { } pending ||
                    db is null || !Path.IsPathFullyQualified(db) || Path.GetFileName(db) != "probe.sqlite3") return;
                probeBackup = null;
                path = Path.Combine(Path.GetDirectoryName(db)!, Guid.NewGuid().ToString("N") + ext);
                var operation = e.DownloadOperation;
                operation.StateChanged += (_, _) =>
                {
                    if (operation.State == CoreWebView2DownloadState.Completed) pending.TrySetResult(path);
                    if (operation.State == CoreWebView2DownloadState.Interrupted)
                        pending.TrySetException(new IOException(operation.InterruptReason.ToString()));
                };
            }
            if (!Path.GetExtension(path).Equals(ext, StringComparison.OrdinalIgnoreCase)) return;
            e.ResultFilePath = path;
            e.Handled = true;
            e.Cancel = false;
        };
        core.ProcessFailed += (_, e) =>
        {
            if (!IsDisposed && e.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited or CoreWebView2ProcessFailedKind.RenderProcessExited)
                Fail("顯示程序已停止，請重新開啟工作台。");
        };
        core.NavigationCompleted += async (_, e) =>
        {
            if (IsDisposed || complete) return;
            if (!e.IsSuccess)
            {
                if (!denied && e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled) Fail("無法連線至本機工作台。");
                return;
            }
            if (smoke)
            {
                try { await ProbeBoard(core, env, home); }
                catch (Exception ex) { if (!IsDisposed) Fail("顯示測試失敗。" + ex.GetType().Name + " " + ex.Message); }
            }
        };
        start.SetSignal(StartSignal.Rest);
        start.Visible = false;
        if (!attached) EnableSwitcher();
        // Loading WebView2 can finish after the user minimized the launcher.
        // Both placement paths set WindowState, so wait for a user restore first.
        void PlaceBoard(object? sender, EventArgs args)
        {
            if (WindowState == FormWindowState.Minimized) return;
            Resize -= PlaceBoard;
            if (!attached) PlaceNewWindow();
            if (flashIndex == 0) WindowLayout.Apply(this, placement, slot, smoke);
            view.Focus();
        }
        view.BringToFront();
        if (WindowState == FormWindowState.Minimized) Resize += PlaceBoard;
        else PlaceBoard(this, EventArgs.Empty);
        if (smoke && !attached)
        {
            if (WindowState != FormWindowState.Minimized) throw new InvalidOperationException("載入時自行還原");
            WindowState = FormWindowState.Normal;
            if (FormBorderStyle != FormBorderStyle.Sizable) throw new InvalidOperationException("未套用工作台尺寸");
        }
        core.Navigate(home.AbsoluteUri);
    }

    void PlaceNewWindow()
    {
        var area = attached && !smoke ? Screen.FromPoint(Cursor.Position).WorkingArea : Screen.FromControl(this).WorkingArea;
        WindowState = FormWindowState.Normal;
        FormBorderStyle = FormBorderStyle.Sizable;
        MaximizeBox = true;
        var bounds = flashIndex > 0 ? WindowLayout.Ticket(area, DeviceDpi, flashIndex)
            : WindowLayout.Workspace(area, DeviceDpi, slot, attached);
        MinimumSize = new Size(Math.Min(bounds.Width, flashIndex > 0 ? Px(324) : 700),
            Math.Min(bounds.Height, flashIndex > 0 ? Px(492) : 500));
        if (smoke) Size = flashIndex > 0 ? bounds.Size : new Size(1440, 900);
        else Bounds = bounds;
    }

    void EnableSwitcher()
    {
        EnableNavigation(slot, target =>
        {
            if (complete || closeRequested) return;
            if (!smoke) GrantForeground(target.pid);
            Send(new { action = "switch", target.key });
        });
        ReportCaption();
    }

    void ReportCaption()
    {
        if (complete || Navigator == null || IsDisposed || Disposing) return;
        wasMinimized = WindowState == FormWindowState.Minimized;
        Send(new { action = "caption", page, symbol = code, minimized = wasMinimized });
    }

    void ReadPageTitle(string title)
    {
        if (complete || !Enabled || title.Length > 160) return;
        if (flashIndex > 0)
        {
            if (!Regex.IsMatch(title, @"^[0-9]{4}$")) return;
            code = title;
        }
        else
        {
            var parsed = Regex.Match(title, @"^(交易台|工作區|訂閱股排行|Steamer)　([0-9A-Z]{4,10}) ");
            if (!parsed.Success) return;
            page = parsed.Groups[1].Value switch
            {
                "工作區" => "studio", "訂閱股排行" => "radar", "Steamer" => "cards", _ => "desk"
            };
            code = parsed.Groups[2].Value;
        }
        ReportCaption();
    }

    void UpdateWindows(JsonElement msg)
    {
        var entries = msg.GetProperty("items").Deserialize<WindowEntry[]>()!;
        var own = entries.First(w => w.slot == slot);
        bool useLight = msg.GetProperty("theme").GetString() == "light";
        if (light != useLight)
        {
            light = useLight;
            FrameTheme(light);
            if (view != null) view.DefaultBackgroundColor = Background;
        }
        Navigator!.Update(entries);
        var subject = $"{own.symbol} {own.name}".Trim();
        var tag = flashIndex > 0 ? own.Label : $"視窗 {slot:00}　{own.page}";
        Caption(tag, subject, environment, live);
        var caption = flashIndex > 0
            ? $"{subject}　閃電下單 {flashIndex}　｜　{environment}　｜　Super Powers"
            : nativeTitle + $"　｜　{own.page}　{subject}";
        if (Text != caption) Text = caption;
    }

    protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
    {
        if (Navigator?.Shortcut(keyData) == true) return true;
        return base.ProcessCmdKey(ref msg, keyData);
    }

    // Offline checks run only with a hidden demo window. They cannot select a
    // broker source, submit credentials, or activate a real desktop profile.
    string? Evidence(string name)
    {
        var folder = Environment.GetEnvironmentVariable("TEST_OUTPUT");
        return smoke && Directory.Exists(folder) ? Path.Combine(folder, name + ".png") : null;
    }
    void Snapshot(string name)
    {
        if (!smoke) return;
        using var bitmap = new Bitmap(start.ClientSize.Width, start.ClientSize.Height);
        start.DrawToBitmap(bitmap, start.ClientRectangle);
        // Test the rendered mask, including the outer row and column that
        // used to retain a one-pixel fringe of the button's original colour.
        int background = start.BackColor.ToArgb();
        int sample = (int)Math.Round(4 * DeviceDpi / 96.0);
        foreach (var button in start.Controls.OfType<Button>().Where(b => b.Visible))
        {
            var r = button.Bounds;
            if (!start.ClientRectangle.Contains(r)) continue;
            if (bitmap.GetPixel(r.Left, r.Top + sample).ToArgb() != background ||
                bitmap.GetPixel(r.Left + sample, r.Top).ToArgb() != background ||
                bitmap.GetPixel(r.Right - 1, r.Bottom - 1 - sample).ToArgb() != background ||
                bitmap.GetPixel(r.Right - 1 - sample, r.Bottom - 1).ToArgb() != background ||
                bitmap.GetPixel(r.Right - 1 - sample, r.Top + sample).ToArgb() != button.BackColor.ToArgb())
                throw new InvalidOperationException("按鈕切角未對齊。");
        }
        if (Evidence(name) is string path) bitmap.Save(path, System.Drawing.Imaging.ImageFormat.Png);
    }
    void ProbeSignal(StartSignal expected)
    {
        if (start.Signal != expected ||
            start.Animating != (expected == StartSignal.Working && StartPage.MotionAllowed))
            throw new InvalidOperationException("啟動狀態與動畫不一致。");
    }

    async Task ProbeWorkingGauge()
    {
        ProbeSignal(StartSignal.Working);
        if (!start.Animating) return;
        // A forced screenshot can look animated even when the UI timer is dead.
        // Require two separate, local invalidations from the real message loop.
        var observed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int frames = 0;
        void GaugeFrame(object? sender, InvalidateEventArgs e)
        {
            if (e.InvalidRect.Width < start.ClientSize.Width / 2 && e.InvalidRect.Height <= Px(12) &&
                ++frames >= 2) observed.TrySetResult();
        }
        start.Invalidated += GaugeFrame;
        try { await observed.Task.WaitAsync(TimeSpan.FromSeconds(4)); }
        finally { start.Invalidated -= GaugeFrame; }
    }

    async Task ProbeStart()
    {
        try
        {
            // Require real WM_PAINTs on the hidden first layout, before any
            // DrawToBitmap call could mask a deferred paint on the lower rows.
            var pending = start.Controls.Cast<Control>()
                .Where(c => c.Visible && start.ClientRectangle.IntersectsWith(c.Bounds))
                .Append(start).Append(this).ToHashSet();
            void Painted(object? sender, PaintEventArgs _) { if (sender is Control c && Opacity == 0) pending.Remove(c); }
            var observed = pending.ToArray();
            foreach (var c in observed) c.Paint += Painted;
            ComposeFirstFrame();
            foreach (var c in observed) c.Paint -= Painted;
            if (pending.Count != 0 || Opacity != 0)
            {
                Fail("啟動畫面尚未完整繪製。" + string.Join(", ", pending.Select(c => c.GetType().Name)));
                return;
            }
            if (!demoMode.Visible || !paperMode.Visible || !brokerMode.Visible ||
                !demoMode.Enabled || !paperMode.Enabled || !brokerMode.Enabled ||
                demoMode.Right > paperMode.Left || paperMode.Right > brokerMode.Left ||
                brokerMode.Right > start.ClientSize.Width || brokerMode.Bottom >= modeSummary.Top ||
                modeSummary.Bottom > warning.Top ||
                mode != "demo" || live || sent || fields.Any(c => c.Visible) ||
                demoMode.BackColor != Accent || brokerMode.BackColor != Field)
                throw new InvalidOperationException();
            ProbeSignal(StartSignal.Rest);
            Snapshot("desktop-offline");
            lightTheme.PerformClick();
            if (!light || live) throw new InvalidOperationException();
            Snapshot("desktop-light");
            brokerMode.PerformClick();
            if (mode != "superpy-readonly" || !live || consent.Checked || !consent.Visible ||
                !password.Visible || !uid.Visible || transcript.Visible || sent ||
                brokerMode.BackColor != Palette.WarningFill || !submit.Text.Contains("實單"))
                throw new InvalidOperationException();
            Snapshot("desktop-live");
            consent.Checked = true;
            paperMode.PerformClick();
            if (mode != "superpy-readonly" || live || consent.Checked || !consent.Visible ||
                paperMode.BackColor != Accent || sent || !submit.Text.Contains("模擬"))
                throw new InvalidOperationException();
            consent.Checked = true;
            brokerMode.PerformClick();
            if (!live || consent.Checked) throw new InvalidOperationException();
            if (warning.Bounds.IntersectsWith(uid.Bounds) || warning.Bottom > uid.Top ||
                warning.Top <= brokerMode.Bottom || warning.PreferredHeight > warning.Height ||
                darkTheme.Width * 96 < 69 * DeviceDpi)
                throw new InvalidOperationException();
            darkTheme.PerformClick();
            Snapshot("desktop-broker-dark");
            paperMode.PerformClick();
            if (!uid.UseSystemPasswordChar || !password.UseSystemPasswordChar || consent.Checked || !consent.Visible)
                throw new InvalidOperationException();
            Snapshot("desktop-start");
            ShowLogin(true);
            AppendLogin("測試資料　正在登入並初始化 SuperPy…", "stage");
            AppendLogin("INFO - [v6.2.04]開始執行 TokenManager", "stdout");
            AppendLogin("----- OnConnected() -----", "stdout");
            AppendLogin("--- IsSucceed:True ReplyString:登入成功", "stdout");
            AppendLogin("[系統訊息] CA 驗證通過，帳務與下單功能已初始化。", "stdout");
            AppendLogin("[系統訊息] API 加載完成，歡迎使用。", "stdout");
            AppendLogin("正在取得可選證券帳號…", "stage");
            if (!transcript.Visible || fields.Any(c => c.Visible) || !transcript.ReadOnly ||
                logArea.Bottom >= status.Top || status.Bottom > submit.Bottom) throw new InvalidOperationException();
            await ProbeWorkingGauge();
            Snapshot("desktop-progress");
            SelectAccount(new[] { "測試資料　證券　分公司 DEMO　帳號 ••••001", "測試資料　證券　分公司 DEMO　帳號 ••••002" });
            ProbeSignal(StartSignal.Rest);
            if (accounts.SelectedIndex != -1 || confirmAccount.Enabled || logArea.Bottom >= status.Top ||
                status.Bottom > accounts.Top || accounts.Bottom > confirmAccount.Top) throw new InvalidOperationException();
            Snapshot("desktop-account-empty");
            accounts.SelectedIndex = 1;
            if (!confirmAccount.Enabled) throw new InvalidOperationException();
            Snapshot("desktop-account-fixture");
            BeginAccountCheck();
            ProbeSignal(StartSignal.Working);
            AppendLogin("[系統訊息] Order 及 Account已加載 ,開始進行補檔", "stdout");
            AppendLogin("[系統訊息] 補檔完成", "stdout");
            if (!transcript.Text.Contains("OnConnected") || !transcript.Text.Contains("補檔完成"))
                throw new InvalidOperationException();
            Snapshot("desktop-account-check");
            ShowLoginFailure("測試資料　帳號或分公司核對失敗，已停止連線。");
            ProbeSignal(StartSignal.Stopped);
            Snapshot("desktop-login-failed");
            using (var log = LoginConsole.History(new[] { new[] { "stdout", "OnConnected()" },
                new[] { "stage", "測試資料　已完成帳號核對" } }, false))
            {
                log.Opacity = 0;
                log.Show(this);
                if (Evidence("desktop-login-history") is string path)
                {
                    using var bitmap = new Bitmap(log.Width, log.Height);
                    log.DrawToBitmap(bitmap, new Rectangle(0, 0, log.Width, log.Height));
                    bitmap.Save(path, System.Drawing.Imaging.ImageFormat.Png);
                }
                log.Close();
            }
            ShowLogin(false);
            lightTheme.PerformClick();
            brokerMode.PerformClick();
            ShowLogin(true);
            AppendLogin("測試資料　正在登入並初始化 SuperPy…", "stage");
            AppendLogin("----- OnConnected() -----", "stdout");
            AppendLogin("--- IsSucceed:True ReplyString:登入成功", "stdout");
            SelectAccount(new[] { "測試資料　證券　分公司 DEMO　帳號 ••••001" });
            Snapshot("desktop-account-light");
            ShowLogin(false);
            darkTheme.PerformClick();
            demoMode.PerformClick();
            if (mode != "demo" || live || consent.Checked || uid.TextLength != 0 || password.TextLength != 0 ||
                fields.Any(c => c.Visible) || sent) throw new InvalidOperationException();
            BeginSession();
            ProbeSignal(StartSignal.Working);
            ProbeMinimize();
        }
        catch (TimeoutException) { Fail("啟動指示條沒有局部更新。"); }
        catch { Fail("表單驗證失敗。"); }
    }
    void ProbeMinimize()
    {
        if (!smoke || mode != "demo" || live) throw new InvalidOperationException();
        var button = Controls.OfType<ChromeButton>().Single(b => b.AccessibleName == "最小化");
        var p = new Point(button.Left + button.Width / 2, button.Top + button.Height / 2);
        var screen = PointToScreen(p);
        var pos = (screen.Y << 16) | (screen.X & 0xffff);
        var hit = Message.Create(Handle, 0x84, 0, pos);
        WndProc(ref hit);
        if (hit.Result != 8) throw new InvalidOperationException("最小化按鈕位置錯誤");
        var down = Message.Create(Handle, 0xa1, hit.Result, pos);
        WndProc(ref down);
        OnMouseUp(new MouseEventArgs(MouseButtons.Left, 1, p.X, p.Y, 0));
        if (WindowState != FormWindowState.Minimized || Capture) throw new InvalidOperationException("未縮小視窗");
    }
    async Task ProbeBoard(CoreWebView2 core, CoreWebView2Environment env, Uri home)
    {
        ProbeSignal(StartSignal.Rest);
        if (mode != "demo" || !smoke || core.Settings.IsWebMessageEnabled || core.Settings.AreHostObjectsAllowed ||
           !LocalPage(home, core.Source) || LocalPage(home, "https://example.invalid/") ||
           LocalPage(home, "http://127.0.0.1:1/")) throw new InvalidOperationException();
        // Bound readiness checks separately from the application's lifetime.
        for (int i = 0; i < 100; i++)
        {
            string ready = flashIndex > 0
                ? "Number(document.querySelector('#flash')?.dataset.seq)>0 && document.querySelectorAll('#flashRows .flashRow').length>=10 && !!document.querySelector('#flashRows [data-side=buy]:not(:disabled)')"
                : "document.querySelector('#sourceName')?.innerText==='合成行情' && (!!document.querySelector('#historyRows tbody') || Number(document.querySelector('#board')?.dataset.seq)>0)";
            if (await core.ExecuteScriptAsync(ready) == "true") break;
            if (i == 99) throw new TimeoutException("初始行情未出現");
            await Task.Delay(100);
        }
        var prior = Bounds;
        ProbeMinimize();
        WindowState = FormWindowState.Normal;
        if (Bounds != prior || core.Source != home.AbsoluteUri) throw new InvalidOperationException("視窗還原錯誤");
        if (flashIndex == 0 && slot == 1) await ProbeTransfer(core);
        if (flashIndex == 0) await core.ExecuteScriptAsync("document.querySelector('[data-view=studio]').click()");
        for (int i = 0; flashIndex == 0 && i < 50; i++)
        {
            if (await core.ExecuteScriptAsync("!!document.querySelector('#board canvas') && !!document.querySelector('#board [data-kind=depth] tbody') && !!document.querySelector('#groupBar [data-target]') && !!document.querySelector('#command') && !document.querySelector('#scenes').hidden") == "true") break;
            if (i == 49) throw new TimeoutException("工作區圖表或五檔未出現");
            await Task.Delay(100);
        }
        if (Evidence((flashIndex > 0 ? "desktop-flash-" : "desktop-workspace-") + slot) is string path)
        {
            await Task.Delay(350);
            await using var file = File.Create(path);
            await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, file);
        }
        if (flashIndex == 1) await ProbeCell(core);
        core.Navigate("about:blank");
        for (int i = 0; i < 20 && !denied; i++) await Task.Delay(50);
        if (!denied || !LocalPage(home, core.Source)) throw new InvalidOperationException();
        Send(new { action = "verified", ok = true, runtime = env.BrowserVersionString });
    }

    async Task ProbeTransfer(CoreWebView2 core)
    {
        if (!smoke || live || mode != "demo") throw new InvalidOperationException();
        // Exercise both sides of a real WebView2 download without OS pickers.
        var downloaded = probeBackup = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var supported = await core.ExecuteScriptAsync("""
            (() => {
              const el = id => document.getElementById(id);
              el('settings').click();
              el('moveLocal').click();
              el('moveImport').click();
              if (el('moveFile').accept !== '.spbackup' || !crypto.subtle) return false;
              el('moveBack').click();
              el('moveExport').click();
              el('movePass').value = el('confirmPass').value = window.probePass = crypto.randomUUID();
              el('moveNext').click();
              return true;
            })()
            """);
        if (supported != "true") throw new InvalidOperationException("換機功能未載入");
        string file = await downloaded.Task.WaitAsync(TimeSpan.FromSeconds(15));
        await core.ExecuteScriptAsync("document.getElementById('moveBack').click(); document.getElementById('moveImport').click()");
        using var doc = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("DOM.getDocument", "{}"));
        int root = doc.RootElement.GetProperty("root").GetProperty("nodeId").GetInt32();
        using var inputNode = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("DOM.querySelector",
            JsonSerializer.Serialize(new { nodeId = root, selector = "#moveFile" })));
        int inputId = inputNode.RootElement.GetProperty("nodeId").GetInt32();
        await core.CallDevToolsProtocolMethodAsync("DOM.setFileInputFiles",
            JsonSerializer.Serialize(new { nodeId = inputId, files = new[] { file } }));
        await core.ExecuteScriptAsync("""
            document.getElementById('movePass').value = window.probePass;
            delete window.probePass;
            document.getElementById('moveNext').click();
            """);
        for (int i = 0; i < 100; i++)
        {
            if (await core.ExecuteScriptAsync("!!document.querySelector('#move .moveCounts')") == "true")
            {
                if (Evidence("desktop-transfer-preview") is string path)
                {
                    await using var outputFile = File.Create(path);
                    await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, outputFile);
                }
                await core.ExecuteScriptAsync("document.getElementById('closeModal').click()");
                return;
            }
            await Task.Delay(100);
        }
        throw new TimeoutException("桌面換機檔未能解密預覽");
    }

    // Exercise WebView2's actual mouse handling with the native context menu
    // disabled. The probe is restricted to the temporary offline smoke engine.
    async Task ProbeCell(CoreWebView2 core)
    {
        if (!smoke || mode != "demo" || live || flashIndex != 1)
            throw new InvalidOperationException();
        async Task Ready(string condition)
        {
            for (int i = 0; i < 50; i++)
            {
                if (await core.ExecuteScriptAsync(condition) == "true") return;
                await Task.Delay(80);
            }
            throw new TimeoutException("離線價梯驗證逾時 " + condition);
        }
        await Ready("!!document.querySelector('#confirmToggle:enabled[aria-checked=true]') && !!document.querySelector('#freeze[aria-pressed=true]')");
        await core.ExecuteScriptAsync("""
            document.getElementById('center').click();
            document.getElementById('confirmToggle').click();
            document.querySelector('#modeDialog[open] #goDirect').click();
            """);
        await Ready("!!document.querySelector('#confirmToggle:enabled[aria-checked=false]')");
        await core.ExecuteScriptAsync("""
            document.querySelector('[data-lots="3"]').click();
            window.probeCell = [...document.querySelectorAll('[data-side=buy]:enabled')].at(-1);
            """);
        async Task Mouse(string button)
        {
            var point = JsonSerializer.Deserialize<double[]>(await core.ExecuteScriptAsync("""
                (() => {
                  const b = window.probeCell.getBoundingClientRect();
                  return [b.x + b.width / 2, b.y + b.height / 2];
                })()
                """))!;
            foreach (var type in new[] { "mousePressed", "mouseReleased" })
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",
                    JsonSerializer.Serialize(new { type, button, x = point[0], y = point[1], clickCount = 1 }));
        }
        await Mouse("left");
        await Ready("window.probeCell.dataset.remaining === '3' && !window.probeCell.disabled");
        await core.ExecuteScriptAsync("""document.querySelector('[data-lots="2"]').click()""");
        await Mouse("right");
        await Ready("window.probeCell.dataset.remaining === '1' && !document.querySelector('dialog[open]')");
        if (Evidence("desktop-flash-decrement") is string path)
        {
            await Task.Delay(100);
            await using var file = File.Create(path);
            await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, file);
        }
    }

    async Task CheckResume()
    {
        var core = view!.CoreWebView2;
        string seq = flashIndex > 0 ? "Number(document.querySelector('#flash').dataset.seq||0)"
                                    : "Number(document.querySelector('#board').dataset.seq||0)";
        int previous = int.Parse(await core.ExecuteScriptAsync(seq));
        for (int i = 0; i < 50; i++)
        {
            await Task.Delay(100);
            if (int.Parse(await core.ExecuteScriptAsync(seq)) > previous)
            {
                Send(new { action = "resumed", ok = true });
                return;
            }
        }
        throw new TimeoutException();
    }
}
