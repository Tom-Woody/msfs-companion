import json
import logging
import os
import sys
import traceback
from pathlib import Path
from typing import Any, Dict


def _setup_path() -> None:
    root = Path(__file__).resolve().parents[4]
    py_deps = root / ".python_deps"
    ext_src = py_deps / "MSFSPythonSimConnectMobiFlightExtension-main" / "src"
    sys.path.insert(0, str(py_deps))
    sys.path.insert(0, str(ext_src))


def _configure_logging() -> None:
    logging.basicConfig(level=logging.WARNING, stream=sys.stderr)
    verbose = os.getenv("MOBIFLIGHT_PYTHON_VERBOSE", "0").lower() in {"1", "true", "yes", "on"}
    if verbose:
        logging.getLogger().setLevel(logging.INFO)

    class _AlreadyCreatedFilter(logging.Filter):
        def filter(self, record: logging.LogRecord) -> bool:
            message = record.getMessage()
            if "SIMCONNECT_EXCEPTION_ALREADY_CREATED" in message:
                return False
            return True

    for name in ("SimConnect.SimConnect",):
        logger = logging.getLogger(name)
        logger.addFilter(_AlreadyCreatedFilter())


_setup_path()
_configure_logging()

from simconnect_mobiflight import SimConnectMobiFlight  # type: ignore
from mobiflight_variable_requests import MobiFlightVariableRequests  # type: ignore


REQUEST_TIMEOUT_MS = int(os.getenv("MOBIFLIGHT_PYTHON_REQUEST_TIMEOUT_MS", "2000"))


class BridgeRuntimeError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


class Bridge:
    def __init__(self) -> None:
        self.state = "starting"
        self.sm = None
        self.vr = None
        self._init()

    def _init(self) -> None:
        try:
            self.sm = SimConnectMobiFlight()
            self.vr = MobiFlightVariableRequests(self.sm)
            self.vr.clear_sim_variables()
            self.state = "ready"
            _log_info("PYBRIDGE_READY init complete")
        except Exception as exc:
            self.state = "degraded"
            raise BridgeRuntimeError("PY_INIT_FAILED", f"Initialization failed: {exc}") from exc

    def get_many(self, names: list[str]) -> Dict[str, Any]:
        self._ensure_ready()
        if not isinstance(names, list):
            raise BridgeRuntimeError("PY_MALFORMED_REQUEST", "names must be a list")

        out: Dict[str, Any] = {}
        for name in names:
            try:
                value = self.vr.get(f"(L:{name})")
                if value is not None:
                    out[name] = value
            except Exception as exc:
                raise BridgeRuntimeError("PY_SIM_UNAVAILABLE", f"Failed reading LVAR {name}: {exc}") from exc
        return out

    def set_expr(self, expr: str) -> bool:
        self._ensure_ready()
        if not isinstance(expr, str) or expr.strip() == "":
            raise BridgeRuntimeError("PY_MALFORMED_REQUEST", "expr must be a non-empty string")

        try:
            self.vr.set(expr)
            return True
        except Exception as exc:
            raise BridgeRuntimeError("PY_SIM_UNAVAILABLE", f"Failed writing expression: {exc}") from exc

    def ping(self) -> str:
        self._ensure_ready()
        return "pong"

    def _ensure_ready(self) -> None:
        if self.state != "ready" or self.vr is None:
            raise BridgeRuntimeError("PY_BRIDGE_UNAVAILABLE", "Bridge not ready")


def _log_info(message: str) -> None:
    if os.getenv("MOBIFLIGHT_PYTHON_VERBOSE", "0").lower() in {"1", "true", "yes", "on"}:
        sys.stderr.write(message + "\n")
        sys.stderr.flush()


def write_msg(message: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()


def error_response(req_id: Any, bridge_state: str, code: str, message: str, include_trace: bool = False) -> Dict[str, Any]:
    payload: Dict[str, Any] = {
        "id": req_id,
        "ok": False,
        "error": message,
        "code": code,
        "bridgeState": bridge_state,
    }
    if include_trace:
        payload["trace"] = traceback.format_exc()
    return payload


def main() -> None:
    try:
        bridge = Bridge()
    except BridgeRuntimeError as exc:
        write_msg(error_response(None, "degraded", exc.code, str(exc), include_trace=True))
        return
    except Exception as exc:
        write_msg(error_response(None, "degraded", "PY_INIT_FAILED", f"Initialization failed: {exc}", include_trace=True))
        return

    write_msg({"type": "ready", "bridgeState": bridge.state})

    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue

        req_id = None
        try:
            msg = json.loads(raw)
            if not isinstance(msg, dict):
                write_msg(error_response(None, bridge.state, "PY_MALFORMED_REQUEST", "Request must be an object"))
                continue

            req_id = msg.get("id")
            method = msg.get("method")
            deadline_ms = msg.get("deadlineMs", REQUEST_TIMEOUT_MS)
            if not isinstance(deadline_ms, int):
                deadline_ms = REQUEST_TIMEOUT_MS

            if method == "get_many":
                names = msg.get("names", [])
                result = bridge.get_many(names)
                write_msg({"id": req_id, "ok": True, "result": result, "bridgeState": bridge.state})
            elif method == "set_expr":
                expr = msg.get("expr", "")
                bridge.set_expr(expr)
                write_msg({"id": req_id, "ok": True, "result": True, "bridgeState": bridge.state})
            elif method == "ping":
                pong = bridge.ping()
                write_msg({"id": req_id, "ok": True, "result": {"value": pong, "deadlineMs": deadline_ms}, "bridgeState": bridge.state})
            else:
                write_msg(error_response(req_id, bridge.state, "PY_MALFORMED_REQUEST", f"Unknown method: {method}"))
        except BridgeRuntimeError as exc:
            write_msg(error_response(req_id, bridge.state, exc.code, str(exc)))
        except Exception as exc:
            bridge.state = "degraded"
            write_msg(error_response(req_id, bridge.state, "PY_UNHANDLED", str(exc), include_trace=True))


if __name__ == "__main__":
    main()

