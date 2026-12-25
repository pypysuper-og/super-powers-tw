using System.Drawing.Drawing2D;

namespace SuperPyTerminal;

// Only the private desktop owner supplies entries. A key identifies one instance,
// even after a window with the same number and symbol has been closed and reopened.
internal sealed record WindowEntry(int slot, int number, string key, int pid, string page,
    string symbol, string name, bool minimized)
{
    internal string Label => $"{page} {number:00}";
    internal string Description => $"{Label}　{symbol} {name}" + (minimized ? "　已最小化" : "");
}

internal sealed class WindowNavigator : IDisposable
{
    readonly ChromeForm form;
    readonly int slot;
    readonly Action<WindowEntry> select;
    readonly ContextMenuStrip menu;
    readonly Panel strip = new() { Visible = false, TabIndex = 2, AccessibleName = "視窗導覽列" };
    readonly List<ChromeButton> tabs = new();
    readonly ChromeButton previous, next, hide;
    internal readonly ChromeButton Toggle;
    internal bool Pinned => pinned;
    bool pinned;
    int offset, capacity, tabWidth;
    WindowEntry[] items = [];
    int Px(int dip) => form.Px(dip);
    Brand.Palette Colors => form.Colors;

    internal WindowNavigator(ChromeForm form, int slot, Action<WindowEntry> select)
    {
        this.form = form;
        this.slot = slot;
        this.select = select;
        menu = new ContextMenuStrip
        {
            AccessibleName = "切換視窗", ShowCheckMargin = false, ShowImageMargin = false,
            Padding = new Padding(1), AutoSize = false, ShowItemToolTips = false, Renderer = new Border(this)
        };
        Toggle = new ChromeButton("切換視窗", PaintToggle) { TabIndex = 1 };
        form.Hints.SetToolTip(Toggle, "所有視窗 (F6)　切換至下一窗 (Ctrl+Tab)");
        Toggle.Click += (_, _) => Open();
        menu.Closing += (_, e) =>
        {
            if (e.CloseReason == ToolStripDropDownCloseReason.AppClicked &&
                Toggle.ClientRectangle.Contains(Toggle.PointToClient(Cursor.Position))) e.Cancel = true;
        };
        menu.Closed += (_, _) => Toggle.Invalidate();
        form.Controls.Add(Toggle);
        form.Controls.Add(strip);
        previous = ActionButton("前一組視窗", -1, () => Page(-1));
        next = ActionButton("下一組視窗", 1, () => Page(1));
        hide = ActionButton("收合導覽列", 0, Pin);
    }

    ChromeButton ActionButton(string label, int direction, Action action)
    {
        var button = new ChromeButton(label, (g, b) =>
        {
            g.Clear(Colors.Background);
            if (b.Hot) ChromeInk.Plate(g, b.ClientRectangle, Px(4), Colors.Field);
            using var pen = new Pen(b.Enabled ? Colors.AccentText : Colors.Muted, Px(1) + .5f);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            int x = b.Width / 2, y = b.Height / 2, d = Px(4), s = Px(2);
            g.DrawLines(pen, direction == 0
                ? new Point[] { new(x - d, y + s), new(x, y - s), new(x + d, y + s) }
                : new Point[] { new(x - direction * s, y - d), new(x + direction * s, y), new(x - direction * s, y + d) });
        });
        form.Hints.SetToolTip(button, label);
        button.Click += (_, _) => action();
        strip.Controls.Add(button);
        return button;
    }

    internal void Update(WindowEntry[] entries)
    {
        if (entries.Length == 0 || entries.All(w => w.slot != slot)) return;
        bool membership = !items.Select(w => w.key).SequenceEqual(entries.Select(w => w.key));
        items = entries;
        if (membership && menu.Visible) menu.Close();
        if (membership)
        {
            while (tabs.Count < items.Length)
            {
                var tab = new ChromeButton("切換視窗", PaintTab);
                tab.Click += (_, _) => { if (tab.Tag is string key) Go(key); };
                strip.Controls.Add(tab);
                tabs.Add(tab);
            }
            offset = 0;
        }
        Toggle.AccessibleDescription = $"已開啟 {items.Length} 個視窗，F6 展開，Ctrl+Tab 切換";
        LayoutTabs();
        Repaint();
    }

    internal void Layout(int right, int top, int height)
    {
        int width = Px(form.Compact ? 64 : 106);
        Toggle.SetBounds(right - width - Px(7), top, width, height);
        strip.SetBounds(form.Inset, form.BarHeight, form.ClientSize.Width - 2 * form.Inset, Px(32));
        strip.Visible = pinned;
        if (pinned) LayoutTabs();
    }

    void Page(int change)
    {
        offset += capacity * change;
        LayoutTabs();
    }

    void LayoutTabs()
    {
        if (!pinned || items.Length == 0 || strip.Width <= 0) return;
        strip.SuspendLayout();
        strip.BackColor = Colors.Background;
        int arrow = Px(28), w = strip.Width - arrow, h = strip.Height - Px(5);
        bool scroll = items.Length * Px(120) > w;
        int x = scroll ? arrow : 0;
        if (scroll) w -= arrow * 2;
        capacity = Math.Min(items.Length, Math.Max(1, w / Px(120)));
        offset = Math.Clamp(offset, 0, items.Length - capacity);
        tabWidth = Math.Min(Px(196), w / capacity);
        previous.Visible = next.Visible = scroll;
        previous.Enabled = offset > 0;
        next.Enabled = offset + capacity < items.Length;
        previous.SetBounds(0, Px(2), arrow, h);
        next.SetBounds(strip.Width - 2 * arrow, Px(2), arrow, h);
        hide.SetBounds(strip.Width - arrow, Px(2), arrow, h);
        for (int i = 0; i < tabs.Count; ++i)
        {
            var b = tabs[i];
            b.Visible = i < capacity;
            if (i >= capacity) continue;
            var item = items[i + offset];
            b.Tag = item.key;
            b.AccessibleName = item.Description + (item.slot == slot ? "　目前視窗" : "");
            form.Hints.SetToolTip(b, b.AccessibleName);
            b.SetBounds(x + i * tabWidth + Px(2), Px(2), tabWidth - Px(3), h);
        }
        strip.ResumeLayout();
    }

    internal void Repaint()
    {
        Toggle.Invalidate();
        if (pinned) strip.Invalidate(true);
        if (menu.Visible) menu.Invalidate(true);
    }

    internal bool Shortcut(Keys keys)
    {
        if (keys == Keys.F6) { Open(); return true; }
        if (keys != (Keys.Control | Keys.Tab) && keys != (Keys.Control | Keys.Shift | Keys.Tab)) return false;
        int i = Array.FindIndex(items, w => w.slot == slot);
        if (i >= 0 && items.Length > 1)
            Go(items[(i + (keys.HasFlag(Keys.Shift) ? -1 : 1) + items.Length) % items.Length].key);
        return true;
    }

    void Go(string key)
    {
        var target = items.FirstOrDefault(w => w.key == key);
        if (target == null || form.IsDisposed) return;
        if (target.slot == slot) form.Body.SelectNextControl(null, true, true, true, true);
        else select(target);
    }

    void Pin()
    {
        pinned = !pinned;
        form.PerformLayout();
        offset = Array.FindIndex(items, item => item.slot == slot) / Math.Max(1, capacity) * capacity;
        LayoutTabs();
        form.Body.SelectNextControl(null, true, true, true, true);
    }

    internal void Open()
    {
        if (menu.Visible) { menu.Close(); return; }
        if (items.Length == 0) return;
        while (menu.Items.Count > 0) menu.Items[0].Dispose();
        var area = Screen.FromControl(form).WorkingArea;
        int width = Math.Min(Px(334), area.Width - Px(12));
        int rowHeight = Math.Min(Px(39), Math.Max(Px(24), (area.Height - Px(84)) / items.Length));
        menu.BackColor = Colors.Background;
        void Add(string text, int height, string? key)
        {
            var row = new Row(this, key) { Text = text, AccessibleName = text, AutoSize = false,
                Size = new Size(width, height), Padding = Padding.Empty, Margin = Padding.Empty };
            row.Click += (_, _) =>
            {
                menu.Close();
                // Release the menu's mouse capture before changing foreground processes.
                form.BeginInvoke(() => { if (!form.IsDisposed) { if (key == null) Pin(); else Go(key); } });
            };
            menu.Items.Add(row);
        }
        foreach (var entry in items) Add(entry.Description + (entry.slot == slot ? "　目前視窗" : ""), rowHeight, entry.key);
        Add(pinned ? "收合導覽列" : "固定導覽列", Px(36), null);
        menu.Size = new Size(width + 2, rowHeight * items.Length + Px(36) + Px(5));
        var point = Toggle.PointToScreen(new Point(Toggle.Width, Toggle.Height));
        point.X = Math.Max(area.Left, point.X - width - 2);
        point.Y = Math.Min(area.Bottom - menu.Height, point.Y);
        menu.Show(point);
        menu.Items[Array.FindIndex(items, w => w.slot == slot)].Select();
        Toggle.Invalidate();
    }

    void PaintToggle(Graphics g, ChromeButton b)
    {
        var p = Colors;
        int w = b.Width, h = b.Height;
        g.Clear(p.Field);
        var ink = b.Hot || menu.Visible ? p.AccentText : p.Ink;
        ChromeInk.Plate(g, new Rectangle(0, Px(2), w, h - Px(4)), Px(5),
            b.Hot || menu.Visible ? Color.FromArgb(36, p.Accent) : p.Background);
        using var pen = new Pen(ink, Math.Max(1, Px(1)));
        int x = Px(11), mid = h / 2;
        g.DrawRectangle(pen, x, mid - Px(2), Px(10), Px(8));
        g.DrawLines(pen, new Point[] { new(x + Px(3), mid - Px(5)), new(x + Px(13), mid - Px(5)), new(x + Px(13), mid + Px(3)) });
        using var font = ChromeInk.Font(Px(12), true);
        string text = form.Compact ? $"{items.Length}" : $"視窗  {items.Length}";
        ChromeInk.Text(g, text, font, ink, new Rectangle(Px(25), 0, w - Px(44), h), true);
        int sign = menu.Visible ? -1 : 1;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.DrawLines(pen, new Point[] { new(w - Px(17), mid - sign * Px(2)), new(w - Px(13), mid + sign * Px(2)),
            new(w - Px(9), mid - sign * Px(2)) });
    }

    void PaintTab(Graphics g, ChromeButton b)
    {
        var p = Colors;
        g.Clear(p.Background);
        var item = items.FirstOrDefault(w => w.key == b.Tag as string);
        if (item == null) return;
        bool here = item.slot == slot;
        ChromeInk.Plate(g, b.ClientRectangle, Px(6), here ? p.Accent : b.Hot ? Color.FromArgb(40, p.Accent) : p.Field);
        using var font = ChromeInk.Font(Px(12), here);
        string label = item.Label + "  " + item.symbol + (b.Width >= Px(166) ? " " + item.name : "");
        ChromeInk.Text(g, label, font, here ? p.OnAccent : item.minimized ? p.Muted : p.Ink,
            Rectangle.Inflate(b.ClientRectangle, -Px(6), 0), true);
    }

    sealed class Border(WindowNavigator nav) : ToolStripSystemRenderer
    {
        protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e)
        {
            using var pen = new Pen(Color.FromArgb(152, nav.Colors.Accent));
            e.Graphics.DrawRectangle(pen, 0, 0, e.ToolStrip.Width - 1, e.ToolStrip.Height - 1);
        }
    }

    sealed class Row(WindowNavigator nav, string? key) : ToolStripMenuItem
    {
        protected override void OnPaint(PaintEventArgs e)
        {
            int P(int dip) => nav.Px(dip);
            var g = e.Graphics;
            var p = nav.Colors;
            using var normal = ChromeInk.Font(P(12));
            using var bold = ChromeInk.Font(P(13), true);
            void Label(string label, int x, int width, Font font, Color ink) =>
                ChromeInk.Text(g, label, font, ink, new Rectangle(x, 0, width, Height));
            using var bg = new SolidBrush(Selected ? p.Field : p.Background);
            g.FillRectangle(bg, 0, 0, Width, Height);
            if (key == null)
            {
                using var rule = new Pen(Color.FromArgb(72, p.Muted));
                g.DrawLine(rule, 0, 0, Width, 0);
                Label(Text ?? "", P(15), P(110), normal, p.AccentText);
                Label("Ctrl+Tab  切換視窗", Width - P(134), P(132), normal, p.Muted);
                return;
            }
            var item = nav.items.FirstOrDefault(w => w.key == key);
            if (item == null) return;
            bool here = item.slot == nav.slot;
            if (here || Selected)
                ChromeInk.Plate(g, new Rectangle(P(5), P(4), Width - P(10), Height - P(8)), P(6),
                    Color.FromArgb(here ? 32 : 15, p.Accent));
            Label(item.Label, P(15), P(94), normal, here ? p.AccentText : p.Muted);
            Label(item.symbol, P(112), P(61), bold, p.Ink);
            string flag = here ? "目前" : item.minimized ? "最小化" : "";
            int right = Width - (flag.Length == 0 ? P(14) : P(62));
            Label(item.name, P(175), right - P(175), normal, p.Ink);
            Label(flag, right + P(6), P(49), normal, here ? p.AccentText : p.Muted);
        }
    }

    public void Dispose() => menu.Dispose();
}
