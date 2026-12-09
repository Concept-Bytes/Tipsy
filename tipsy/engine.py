"""The pour engine: one job at a time, always stoppable.

A job is a list of steps (one per pump). Steps run up to `max_pumps_at_once`
together, longest first, so a drink takes about as long as its biggest pour.
"""
from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from . import hardware, store

logger = logging.getLogger('tipsy.engine')


class Busy(Exception):
    pass


class CannotPour(Exception):
    pass


class Engine:
    def __init__(self):
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._job: dict | None = None
        self._thread: threading.Thread | None = None
        self._counter = 0
        self.on_change = lambda: None   # set by the server to push live updates

    # ------------------------------------------------------------ planning

    @staticmethod
    def pumps_for(ingredient: str, pumps: list[dict]) -> list[dict]:
        wanted = ingredient.strip().lower()
        return [p for p in pumps if p['ingredient'].strip().lower() == wanted and wanted]

    def missing_ingredients(self, drink: dict, pumps: list[dict] | None = None) -> list[str]:
        pumps = pumps if pumps is not None else store.get_pumps()
        return [i['name'] for i in drink['ingredients'] if not self.pumps_for(i['name'], pumps)]

    def plan_pour(self, drink: dict, size: str = 'single') -> list[dict]:
        """Turn a recipe into pump steps. An ingredient loaded on several pumps is
        split evenly between them, which shortens the longest pour."""
        settings = store.get_settings()
        pumps = store.get_pumps()
        missing = self.missing_ingredients(drink, pumps)
        if missing:
            raise CannotPour('Not on any pump: ' + ', '.join(missing))
        factor = 2.0 if size == 'double' else 1.0
        steps = []
        for item in drink['ingredients']:
            matches = self.pumps_for(item['name'], pumps)
            share = item['oz'] * factor / len(matches)
            for pump in matches:
                rate = pump['seconds_per_oz'] or settings['seconds_per_oz']
                steps.append(self._step(pump, item['name'], round(share, 2), share * rate, settings))
        steps.sort(key=lambda s: s['seconds'], reverse=True)
        return steps

    @staticmethod
    def _step(pump: dict, label: str, oz: float | None, seconds: float, settings: dict,
              direction: str = 'forward') -> dict:
        return {
            'pump': pump['id'],
            'label': label,
            'oz': oz,
            'seconds': round(seconds, 2),
            'direction': direction,
            'invert': settings['invert_direction'] != pump['reverse'],
            'state': 'waiting',
            'started_at': None,
        }

    # ------------------------------------------------------------- starting

    def pour(self, drink: dict, size: str = 'single') -> dict:
        steps = self.plan_pour(drink, size)
        settings = store.get_settings()
        return self._start('pour', drink['fun_name'] or drink['name'], steps,
                           settings['max_pumps_at_once'], settings['retraction_seconds'],
                           extra={'drink_id': drink['id'], 'size': size})

    def run_pumps(self, kind: str, pump_ids: list[int], seconds: float, direction: str | None = None) -> dict:
        """Prime, clean or test pumps. Runs them one after another. Cleaning runs in reverse."""
        direction = direction or ('reverse' if kind == 'clean' else 'forward')
        settings = store.get_settings()
        pumps = {p['id']: p for p in store.get_pumps()}
        seconds = min(120.0, max(0.5, float(seconds)))
        steps = []
        for pid in pump_ids:
            pump = pumps[pid]
            label = pump['ingredient'] or f'Pump {pid}'
            steps.append(self._step(pump, label, None, seconds, settings, direction))
        if not steps:
            raise CannotPour('No pumps to run.')
        titles = {'prime': 'Priming', 'clean': 'Emptying lines', 'flush': 'Flushing', 'test': 'Test pour'}
        return self._start(kind, titles.get(kind, kind.title()), steps, 1, 0.0)

    def _start(self, kind, title, steps, at_once, retraction, extra=None) -> dict:
        with self._lock:
            if self._job and self._job['status'] == 'running':
                raise Busy('Tipsy is already pouring.')
            self._counter += 1
            self._stop.clear()
            self._job = {
                'id': self._counter,
                'kind': kind,
                'title': title,
                'status': 'running',
                'steps': steps,
                'started_at': time.time(),
                'finished_at': None,
                'retraction': retraction,
                # Wall-clock estimate, used by the UIs to draw the progress ring.
                'estimate': self._estimate(steps, at_once, retraction),
                **(extra or {}),
            }
            self._thread = threading.Thread(target=self._run, args=(self._job, at_once, retraction), daemon=True)
            self._thread.start()
        self.on_change()
        return self.snapshot()

    @staticmethod
    def _estimate(steps, at_once, retraction) -> float:
        """Simulate the worker pool to predict how long the job takes."""
        lanes = [0.0] * max(1, at_once)
        for step in steps:
            lane = lanes.index(min(lanes))
            lanes[lane] += step['seconds'] + 2 * retraction
        return round(max(lanes), 2)

    # -------------------------------------------------------------- running

    def _run_step(self, step: dict, retraction: float) -> None:
        if self._stop.is_set():
            step['state'] = 'skipped'
            return
        index = step['pump'] - 1
        step['state'] = 'running'
        step['started_at'] = time.time()
        self.on_change()
        try:
            run = hardware.reverse if step['direction'] == 'reverse' else hardware.forward
            run(index, step['invert'])
            # The pour time includes the retraction, so the pulled-back liquid is replaced.
            stopped = self._stop.wait(step['seconds'] + retraction)
            if not stopped and retraction:
                hardware.reverse(index, step['invert'])
                self._stop.wait(retraction)
            step['state'] = 'stopped' if self._stop.is_set() else 'done'
        finally:
            hardware.stop(index)
            self.on_change()

    def _run(self, job: dict, at_once: int, retraction: float) -> None:
        try:
            with ThreadPoolExecutor(max_workers=max(1, at_once)) as pool:
                list(pool.map(lambda s: self._run_step(s, retraction), job['steps']))
            job['status'] = 'stopped' if self._stop.is_set() else 'done'
        except Exception:
            logger.exception('Job failed')
            job['status'] = 'error'
        finally:
            hardware.stop_all()
            job['finished_at'] = time.time()
            self.on_change()

    # -------------------------------------------------------------- control

    def stop(self) -> dict | None:
        self._stop.set()
        hardware.stop_all()
        thread = self._thread
        if thread and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=3)
        return self.snapshot()

    def busy(self) -> bool:
        return bool(self._job and self._job['status'] == 'running')

    def wait(self, timeout: float | None = None) -> None:
        if self._thread:
            self._thread.join(timeout)

    def snapshot(self) -> dict | None:
        job = self._job
        if not job:
            return None
        now = time.time()
        end = job['finished_at'] or now
        out = {k: v for k, v in job.items() if k != 'steps'}
        out['elapsed'] = round(end - job['started_at'], 2)
        out['now'] = now
        out['steps'] = []
        for step in job['steps']:
            s = {k: step[k] for k in ('pump', 'label', 'oz', 'seconds', 'state', 'direction')}
            if step['state'] == 'running':
                s['progress'] = min(1.0, (now - step['started_at']) / max(0.01, step['seconds']))
            else:
                s['progress'] = 1.0 if step['state'] == 'done' else 0.0
            out['steps'].append(s)
        if job['status'] == 'done':
            out['progress'] = 1.0
        else:
            out['progress'] = min(0.99, out['elapsed'] / max(0.01, job['estimate']))
        return out


engine = Engine()
