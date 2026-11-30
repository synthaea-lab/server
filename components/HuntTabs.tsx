import { Tabs } from "@/components/ui/Tabs";

/** Searching and saving a search are one job: the tabs say so on both pages. */
export function HuntTabs({ current }: { current: "/console/hunts" | "/console/hunts/search" }) {
  return (
    <Tabs
      label="Hunting"
      current={current}
      tabs={[
        { href: "/console/hunts", label: "Saved hunts" },
        { href: "/console/hunts/search", label: "Search" },
      ]}
    />
  );
}
