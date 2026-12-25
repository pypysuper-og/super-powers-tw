"""App-local market time. The NTP decoder and consensus follow the BubbleExit clock.

One worker per connected session. No database, Windows clock changes or market data
in these requests. Local IPC latency and order timeouts keep their original clocks.
"""

import asyncio
from dataclasses import dataclass
from ipaddress import ip_address
from itertools import combinations
import secrets
import socket
from statistics import median
import struct
import sys
import time
from threading import Event, Thread


SOURCES = ('time.stdtime.gov.tw', 'time.cloudflare.com', 'ntp.nict.jp', 'time.nist.gov')
POLL_SECONDS = 30 * 60
RETRY_SECONDS = 5 * 60
HOLD_SECONDS = 2 * 60 * 60
MAX_OFFSET = 60.0
MAX_SPREAD = .250
MAX_RTT = .500
NTP_EPOCH = 2_208_988_800
ERA = 1 << 32


@dataclass(frozen=True)
class Sample:
    source: str
    # UTC Unix seconds at monotonic zero. A later OS time adjustment is not added again.
    origin: float
    rtt: float
    peer: str = ''


class Refused(ValueError):
    """Stop asking a server which explicitly declines service."""


def decode(host, reply, nonce, sent, received, local, *, peer=''):
    if len(reply) < 48 or reply[24:32] != nonce:
        raise ValueError('unmatched reply')
    header, stratum = reply[:2]
    if header & 7 != 4 or (header >> 3) & 7 not in (3, 4):
        raise ValueError('unexpected server mode or version')
    if stratum == 0:
        raise Refused('server refused query')
    if header >> 6 == 3 or stratum > 15:
        raise ValueError('server unsynchronized')
    delay, dispersion = struct.unpack('!iI', reply[4:12])
    if abs(delay) / 131072 + dispersion / 65536 > 1:
        raise ValueError('server time uncertainty too large')
    rtt = received - sent
    if not 0 <= rtt <= MAX_RTT:
        raise ValueError('unreliable round trip')
    t2, t3 = struct.unpack('!QQ', reply[32:48])
    if not t2 or not t3:
        raise ValueError('missing server timestamps')

    def unix(t):
        stamp = t / ERA - NTP_EPOCH
        return stamp + round((local - stamp) / ERA) * ERA

    inbound, outbound = unix(t2), unix(t3)
    if not 0 <= outbound - inbound <= rtt + .002:
        raise ValueError('invalid processing time')
    # The two midpoints give the NTP offset without trusting the wall clock during I/O.
    return Sample(host, (inbound + outbound - sent - received) / 2, rtt, peer)


async def probe(host):
    loop = asyncio.get_running_loop()
    async with asyncio.timeout(2):
        addresses = await loop.getaddrinfo(host, 123, type=socket.SOCK_DGRAM)
        addresses = [entry for entry in addresses if ip_address(entry[4][0]).is_global]
        if not addresses:
            raise OSError('no time service address')
        family, kind, protocol, _, address = addresses[0]
        with socket.socket(family, kind, protocol) as sock:
            sock.setblocking(False)
            await loop.sock_connect(sock, address)
            nonce = secrets.token_bytes(8)
            request = b'\x23' + bytes(39) + nonce
            sent = time.monotonic()
            await loop.sock_sendall(sock, request)
            reply = await loop.sock_recv(sock, 512)
            return decode(host, reply, nonce, sent, time.monotonic(), time.time(), peer=address[0])


def consensus(samples):
    # Only count each operator once. No single host, split vote or ambiguous chain.
    sources = {s.source: s for s in samples}
    values = sorted({s.peer or s.source: s.origin for s in sources.values()}.values())
    for size in range(len(values), max(1, len(values) // 2), -1):
        groups = [g for g in combinations(values, size) if g[-1] - g[0] <= MAX_SPREAD]
        if groups:
            return (median(groups[0]), size) if len(groups) == 1 else None
    return None


@dataclass(frozen=True)
class Fix:
    origin: float
    checked: float
    sources: int
    adjustment: float = 0

    def instant(self, tick):
        # Move smoothly between good observations. Each refresh spans at most 250 ms.
        return self.origin + tick - self.adjustment * max(0., 1 - (tick - self.checked) / 30)


def _sleep_bias():
    """Measure accumulated Windows sleep time independently of clock adjustments."""
    if sys.platform != 'win32':
        return None
    try:
        import ctypes
        kernel = ctypes.windll.kernel32
        uptime = kernel['GetTickCount64']
        uptime.restype = ctypes.c_uint64
        awake = ctypes.c_uint64()
        if kernel.QueryUnbiasedInterruptTime(ctypes.byref(awake)):
            return uptime() / 1000 - awake.value / 10_000_000
    except (AttributeError, ImportError, OSError):
        pass
    return None


class MarketClock:
    """The background worker writes immutable fixes. Callbacks never wait on the network."""

    def __init__(self, *, query=probe, monotonic=time.monotonic, wall=time.time, sleep_bias=_sleep_bias):
        self.query, self.monotonic, self.wall = query, monotonic, wall
        self.sleep_bias = sleep_bias
        self.fix = None
        self.issue = "checking"
        self.refused = set()
        self.first_check = Event()
        self._requested = Event()
        self._stop = Event()
        self._next_extra = 0.0
        self._last_resume_check = self._last_sleep_bias = None
        self._worker = Thread(target=self._run, name="market-clock", daemon=True)

    def start(self):
        self._worker.start()

    def close(self):
        self._stop.set()
        self._requested.set()
        if self._worker.is_alive():
            self._worker.join(3)

    async def refresh(self):
        hosts = [host for host in SOURCES if host not in self.refused]
        replies = await asyncio.gather(*(self.query(host) for host in hosts), return_exceptions=True)
        self.refused.update(host for host, reply in zip(hosts, replies) if isinstance(reply, Refused))
        samples = [r for r in replies if isinstance(r, Sample)]
        result = consensus(samples)
        if not result:
            self.issue = "disagreement" if len(samples) >= 2 else "unavailable"
            return
        origin, sources = result
        tick = self.monotonic()
        if abs(origin + tick - self.wall()) > MAX_OFFSET:
            self.issue = "out_of_range"
            return
        last = self.fix
        change = 0.0
        if last and 0 <= tick - last.checked < HOLD_SECONDS:
            change = origin + tick - last.instant(tick)
            if abs(change) > MAX_SPREAD:
                self.issue = "disagreement"
                return
        self.fix = Fix(origin, tick, sources, change)
        self.issue = None

    def request_check(self, *, resumed=False):
        # Many symbols or windows can notice the same skew. They wake one worker.
        if not resumed and (self.issue or self.monotonic() < self._next_extra):
            return
        self._requested.set()

    def check_resume(self):
        now, bias = self.monotonic(), self.sleep_bias()
        if bias is not None and self._last_sleep_bias is not None:
            if bias - self._last_sleep_bias > 0.25:
                self.request_check(resumed=True)
        elif self._last_resume_check is not None and now - self._last_resume_check >= 5:
            self.request_check()
        self._last_sleep_bias, self._last_resume_check = bias, now

    def _run(self):
        while not self._stop.is_set():
            self._requested.clear()
            self._next_extra = self.monotonic() + RETRY_SECONDS
            self._last_sleep_bias, self._last_resume_check = self.sleep_bias(), self.monotonic()
            try:
                asyncio.run(self.refresh())
            except Exception:
                self.issue = "unavailable"
            finally:
                self.first_check.set()
            due = self.monotonic() + (RETRY_SECONDS if self.issue else POLL_SECONDS)
            while not self._stop.is_set() and self.monotonic() < due:
                if self._requested.wait(1):
                    break
                self.check_resume()

    def timestamp(self):
        fix = self.fix
        if fix:
            now = self.monotonic()
            if 0 <= now - fix.checked < HOLD_SECONDS:
                return fix.instant(now)
        return self.wall()

    def status(self):
        fix = self.fix
        now = self.monotonic()
        age = now - fix.checked if fix else None
        current = fix and 0 <= age < HOLD_SECONDS
        state = "holdover" if self.issue else "synced"
        return dict(
            state=state if current else "expired" if fix else self.issue,
            issue=self.issue,
            sources=fix.sources if fix else 0,
            ageSeconds=int(age) if age is not None else None,
            offsetMs=round((fix.instant(now) - self.wall()) * 1000) if current else None,
        )
