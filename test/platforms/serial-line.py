"""Joins two serial ports of this computer, as a cable does: `serial-line.py /dev/ttyLAB0 /dev/ttyLAB1`."""

import os
import pty
import select
import sys
import time
import tty

WAIT_SECONDS = 0.05
READ_BYTES = 4096

ends = []
for name in sys.argv[1:]:
    main, port = pty.openpty()
    tty.setraw(port)
    path = os.ttyname(port)
    os.chmod(path, 0o666)
    if os.path.lexists(name):
        os.unlink(name)
    os.symlink(path, name)
    ends.append((main, port))

(first, _), (second, _) = ends
while True:
    for source in select.select([first, second], [], [])[0]:
        try:
            os.write(second if source == first else first, os.read(source, READ_BYTES))
        except OSError:
            # A new login closes the port for a short time.
            time.sleep(WAIT_SECONDS)
