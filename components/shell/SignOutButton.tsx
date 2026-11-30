"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/** Ends the session, then shows the sign-in page; a failed request leaves the user signed in and says so. */
export function SignOutButton() {
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(false);

  async function signOut() {
    setPending(true);
    setFailed(false);
    try {
      const res = await fetch("/api/auth/sign-out", { method: "POST" });
      if (!res.ok) {
        setFailed(true);
        return;
      }
      router.push("/login");
      router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={signOut}
        disabled={pending}
        className="rounded px-1.5 py-0.5 text-xs text-fg-subtle hover:bg-raised hover:text-fg disabled:opacity-50"
      >
        {pending ? "Signing out…" : "Sign out"}
      </button>
      {failed && <span role="alert" className="text-xs text-danger">Sign-out failed</span>}
    </>
  );
}
