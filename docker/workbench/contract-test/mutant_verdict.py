"""mutant_verdict.py - the kill rule the python mutant runners share (rw-mutant-runner-align, round 2).
A mutant is KILLED only when the run failed AND at least one NAMED test failed; a non-zero exit with no failing test (a crash, a timeout,
an import error) is an ERROR: it proves nothing about the mutant. Exit 0 with no failing test is SURVIVED.
Load it from a runner that may run under `python -I` (which keeps the script's folder off sys.path):
    import importlib.util, os
    _s = importlib.util.spec_from_file_location("mutant_verdict", os.path.join(os.path.dirname(os.path.abspath(__file__)), "mutant_verdict.py"))
    mutant_verdict = importlib.util.module_from_spec(_s); _s.loader.exec_module(mutant_verdict)
Self test: python -I test_mutant_verdict.py"""


def judge(code, compiled, failed):
    """-> 'killed' | 'survived' | 'error'. `compiled` False (a type error) is never a kill; `failed` is the names of the failing tests."""
    if code != 0 and compiled and failed:
        return "killed"
    if code != 0:
        return "error"
    return "survived"
