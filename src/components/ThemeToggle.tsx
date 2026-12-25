import { Moon, Sun } from "lucide-react";
import { useCompareStore } from "../store/compare";

export function ThemeToggle() {
  const theme = useCompareStore((s) => s.theme);
  const toggleTheme = useCompareStore((s) => s.toggleTheme);
  const dark = theme === "dark";
  return (
    <button
      type="button"
      className="ps-icon-btn"
      onClick={toggleTheme}
      title={dark ? "切换到浅色主题" : "切换到深色主题"}
      aria-label={dark ? "切换到浅色主题" : "切换到深色主题"}
    >
      {dark ? <Sun size={15} /> : <Moon size={15} />}
    </button>
  );
}
