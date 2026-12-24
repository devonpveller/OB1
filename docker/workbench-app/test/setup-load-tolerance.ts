// rw-gate-load-flakes: the image gate runs these suites in parallel on a host that other work shares. Testing Library's
// default for waitFor/findBy* is 1000 ms of real time, which a starved machine overruns while the code is still correct.
// Every awaited condition here waits for a thing to HAPPEN (it returns the moment it does), so a generous bound costs
// nothing when the machine is quiet and only changes how long a genuine failure takes to be reported.
// Tests that pass their own { timeout } keep it.
import { configure } from "@testing-library/react";


configure({ asyncUtilTimeout: Number(process.env.WAITFOR_MS) || 150000 }); // (WAITFOR_MS: the mutant runs shorten it so a failing case is reported in seconds)

