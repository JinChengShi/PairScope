import { useEffect } from "react";
import { CompareView } from "./components/CompareView";
import { StartView } from "./components/StartView";
import { useCompareStore } from "./store/compare";

export default function App() {
  const phase = useCompareStore((s) => s.phase);
  const summary = useCompareStore((s) => s.summary);
  const initTheme = useCompareStore((s) => s.initTheme);

  useEffect(() => {
    initTheme();
  }, [initTheme]);

  if (summary && phase !== "error") {
    return <CompareView />;
  }
  return <StartView />;
}
