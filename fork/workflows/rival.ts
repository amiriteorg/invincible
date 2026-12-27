// A contest a person starts (RESEARCH.md): two candidates change a project, and both are measured against it unchanged.
//   invapp workflow start rival --key <key> --input '{"project":"/…","baseCommit":"…","task":"…","adapter":"fixture-v1",…}'
import { contest } from "./lib/contest-run.ts";

export default contest("rival");
