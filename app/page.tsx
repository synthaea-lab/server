import { redirect } from "next/navigation";

/** The console is the product: the root sends a signed-in user there, and the console's guard sends anyone else to sign in. */
export default function Home() {
  redirect("/console");
}
