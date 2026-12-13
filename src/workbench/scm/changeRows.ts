// The rows of changed files in Source Control, for the commands about them.

import { rowKind } from "../ui/rowKind";
import type { GitResource } from "./gitModel";

export const changeRows = rowKind<GitResource>("scmChangeFocused");
