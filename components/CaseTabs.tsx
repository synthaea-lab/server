import { Tabs } from "@/components/ui/Tabs";

/** Host cases and fleet cases are two lists of one job: the tabs say so on both pages. */
export function CaseTabs({ current }: { current: "/console/cases" | "/console/fleet-cases" }) {
  return (
    <Tabs
      label="Case lists"
      current={current}
      tabs={[
        { href: "/console/cases", label: "Host cases" },
        { href: "/console/fleet-cases", label: "Fleet cases" },
      ]}
    />
  );
}
