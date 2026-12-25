"""Session-only display groups. No SDK, order, account or database work."""

from threading import RLock

GROUPS = ("A", "B", "C")


def check_groups(groups, symbols):
    if (
        type(groups) is not dict
        or set(groups) != set(GROUPS)
        or not all(type(code) is str and code in symbols for code in groups.values())
    ):
        raise ValueError("連動群組只能使用目前行情中的商品")


class Links:
    def __init__(self, symbols, readers):
        self.symbols = tuple(symbols)
        self.readers = readers
        # Serializes scene replacement against user group assignments. It is
        # never needed by the quote producer, consumers, or rendering loop.
        self.writer = RLock()
        self.current = dict(
            revision=0,
            scene=0,
            groups={g: self.symbols[i % len(self.symbols)] for i, g in enumerate(GROUPS)},
        )

    def select(self, obj):
        if set(obj) - {"scene"} != {"group", "symbol"} or obj["group"] not in GROUPS:
            raise ValueError("請選擇 A、B 或 C 組")
        with self.writer:
            epoch = obj.get("scene", self.current["scene"])
            if type(epoch) is not int or epoch != self.current["scene"]:
                raise ValueError("情境已切換，請重新選擇股票")
            return self.update({**self.current["groups"], obj["group"]: obj["symbol"]})

    def update(self, groups, *, restored=False):
        check_groups(groups, self.symbols)
        with self.writer, self.readers:
            old = self.current
            if restored or groups != old["groups"]:
                # A fresh record is published as one object. Stream readers
                # never observe the mappings for two different updates mixed.
                self.current = dict(
                    revision=old["revision"] + 1,
                    scene=old["scene"] + int(restored),
                    groups=groups.copy(),
                )
                self.readers.notify_all()
            return self.current
