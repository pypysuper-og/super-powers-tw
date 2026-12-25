namespace SuperPyTerminal;

internal static class ExitConfirmation
{
    internal static bool Ask(Form owner, bool active, bool broker, bool smoke, string? image, bool testYes = false, bool light = false, bool live = false)
    {
        var palette = Brand.Colors(light);
        using var dialog = new ChromeForm
        {
            Text = "退出 Super Powers",
            BackColor = palette.Background,
            ForeColor = palette.Ink,
            Font = owner.Font,
            StartPosition = FormStartPosition.CenterParent,
            FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false,
            MinimizeBox = false,
            ShowInTaskbar = false,
            AutoScaleDimensions = new SizeF(96, 96),
            AutoScaleMode = AutoScaleMode.Dpi,
            ClientSize = new Size(494, 237),
            ContentSize = new Size(494, 237),
        };
        dialog.FrameTheme(light);
        dialog.Body.Paint += (_, e) =>
        {
            using var brush = new SolidBrush(live ? palette.Warning : palette.Accent);
            var w = dialog.Body.ClientSize.Width;
            int h = Math.Max(4, dialog.DeviceDpi / 18);
            e.Graphics.FillPolygon(brush, new Point[] { new(0, 0), new(w, 0),
                new(w, h), new(w * 2 / 3, h), new(w * 2 / 3 - h, h / 2), new(0, h / 2) });
        };
        using var heading = new Font(owner.Font.FontFamily, 14, FontStyle.Bold);
        dialog.Body.Controls.Add(new Label
        {
            Bounds = new Rectangle(24, 20, 450, 38),
            Font = heading,
            Text = active ? "關閉最後一個視窗並退出程式？" : "確定要退出程式？",
        });
        string primary = !active ? "將停止準備連線。若已登入，會嘗試登出。" :
            broker ? "將停止行情訂閱、登出 SuperPy 並關閉共用引擎。" :
            "將停止合成行情並關閉共用引擎。";
        dialog.Body.Controls.Add(new Label
        {
            Bounds = new Rectangle(25, 68, 448, 62),
            Text = primary + (live ? "\r\n已送出的實單仍可能成交，請至券商核對回報。" : active ? "\r\n模擬帳本和監控會清空，已存版面與回放片段會保留。" : ""),
        });
        dialog.Body.Controls.Add(new Label
        {
            Bounds = new Rectangle(25, 132, 448, 32),
            Text = "程式不會取消或修改券商端的在途委託。",
            ForeColor = palette.Warning,
        });
        Button Choice(string text, int x, DialogResult result, Color bg, Color fg)
        {
            var button = new Button
            {
                Text = text,
                DialogResult = result,
                Bounds = new Rectangle(x, 176, 106, 40),
                FlatStyle = FlatStyle.Flat,
                BackColor = bg,
                ForeColor = fg,
                UseVisualStyleBackColor = false
            };
            button.FlatAppearance.BorderSize = 0;
            button.Paint += (_, e) => Brand.DrawButton(e.Graphics, button, palette);
            dialog.Body.Controls.Add(button);
            return button;
        }
        var cancel = Choice("取消", 362, DialogResult.Cancel, palette.Accent, palette.OnAccent);
        var yes = Choice("退出", 244, DialogResult.Yes, palette.Field, dialog.ForeColor);
        dialog.CancelButton = cancel;
        dialog.AcceptButton = cancel;
        dialog.ActiveControl = cancel;
        if (smoke)
        {
            dialog.Opacity = 0;
            dialog.Shown += (_, _) =>
            {
                if (dialog.ActiveControl != cancel || dialog.AcceptButton != cancel || dialog.CancelButton != cancel)
                    throw new InvalidOperationException();
                if (image != null)
                {
                    using var bitmap = new Bitmap(dialog.Width, dialog.Height);
                    dialog.DrawToBitmap(bitmap, new Rectangle(Point.Empty, dialog.Size));
                    bitmap.Save(image, System.Drawing.Imaging.ImageFormat.Png);
                }
                (testYes ? yes : cancel).PerformClick();
            };
        }
        return dialog.ShowDialog(owner) == DialogResult.Yes;
    }
}
