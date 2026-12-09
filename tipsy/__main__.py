"""Start Tipsy:  python -m tipsy"""
import logging
import os

import uvicorn

from .server import PORT

if __name__ == '__main__':
    logging.basicConfig(level=os.getenv('TIPSY_LOG', 'INFO'), format='%(levelname)s %(name)s: %(message)s')
    uvicorn.run('tipsy.server:app', host='0.0.0.0', port=PORT, log_level='warning')
