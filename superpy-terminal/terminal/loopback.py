"""Closing denied loopback requests on the UI and local MCP listeners."""


def finish_denied_post(handler):
    """After sending the denial, briefly accept a single pending body write.

    On Windows a close between the client's header and body writes may reset
    the socket and erase the denial. Never parse, dispatch or reuse this input.
    """
    handler.close_connection = True
    headers = handler.headers
    if handler.command != "POST" or "Transfer-Encoding" in headers:
        return
    sizes = headers.get_all("Content-Length", [])
    if len(sizes) != 1 or not sizes[0].isascii() or not sizes[0].isdecimal() or len(sizes[0]) > 4:
        return
    size = int(sizes[0])
    if 0 < size <= 8192:
        try:
            handler.connection.settimeout(0.1)
            handler.rfile.read1(size)
        except OSError:
            pass  # The response has already been sent. There is nothing to retry.
