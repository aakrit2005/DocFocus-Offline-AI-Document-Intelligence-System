import logging
from logging.handlers import RotatingFileHandler

import config


def setup_logger():
    log = logging.getLogger("AirGappedRAG")
    log.setLevel(logging.INFO)
    log.propagate = False

    if not log.handlers:
        console = logging.StreamHandler()
        console.setFormatter(logging.Formatter("%(levelname)s: %(message)s"))
        log.addHandler(console)
        try:
            fh = RotatingFileHandler(config.LOG_DIR / "app.log", maxBytes=5 * 1024 * 1024, backupCount=3)
            fh.setFormatter(logging.Formatter(
                "%(asctime)s | %(levelname)-8s | %(module)s:%(lineno)d | %(message)s"
            ))
            log.addHandler(fh)
        except OSError as e:  # read-only dir etc. - never crash on logging
            log.warning(f"File logging disabled: {e}")
    return log


logger = setup_logger()