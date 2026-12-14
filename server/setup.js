// Command-line setup for a real installation. Run it with the server stopped:
//
//   npm run setup -- --office "Riverbend County District Attorney" \
//     --admin jsmith --name "J. Smith" --role "Chief Deputy DA" [--remove-demo]
//   npm run setup -- --remove-demo
//
// Creating the first office needs access to the server's data folder, which
// is why it is a command and not a page: nobody can do it through the web.
import * as store from "./store.js";
import { createOffice, removeDemoOffices } from "./offices.js";
import { refuseIfRunning } from "./ops.js";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const usage = () => {
  console.log(`Usage:
  npm run setup -- --office "Office name" --admin <username> --name "Full name" [--role "Title"] [--remove-demo]
  npm run setup -- --remove-demo

Stop the Nyaya server first.`);
  process.exit(1);
};

await refuseIfRunning("setup");


if (!args.length || (!opt("office") && !args.includes("--remove-demo"))) usage();

store.load();
try {
  if (opt("office")) {
    const { office, admin, password } = createOffice({ name: opt("office"), adminUsername: opt("admin"), adminName: opt("name"), adminRole: opt("role") });
    console.log(`\nCreated office "${office.name}" (${office.id}).`);
    console.log(`Administrator: ${admin.name} (username ${admin.username})`);
    console.log(`Temporary password: ${password}`);
    console.log("Give it to them privately. They must choose a new password when they first sign in. It is not shown again.\n");
  }
  if (args.includes("--remove-demo")) {
    const n = removeDemoOffices();
    console.log(n ? `Removed ${n.offices} demo offices, ${n.users} demo accounts, ${n.cases} demo cases and ${n.files} files.` : "There are no demo offices.");
  }
  store.flush();
} catch (e) {
  console.error(`Setup failed: ${e.message}`);
  process.exit(1);
}
