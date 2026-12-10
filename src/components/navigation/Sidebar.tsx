import { ChevronDown, MoreHorizontal } from "lucide-react";
import { NavLink, useLocation } from "react-router-dom";
import { Menu } from "../ui/Menu";
import { moreDestinations, primaryDestinations, settingsDestination } from "./navigation";

export function Sidebar() {
  const location = useLocation();
  const moreActive = moreDestinations.some((destination) => location.pathname.startsWith(destination.path));
  const SettingsIcon = settingsDestination.icon;
  return (
    <aside className="sidebar" aria-label="Primary navigation">
      {primaryDestinations.map(({ path, label, icon: Icon, end }) => (
        <NavLink key={path} to={path} end={end} className={({ isActive }) => `nav-link${isActive ? " active" : ""}`} title={label}>
          <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
          <span>{label}</span>
        </NavLink>
      ))}
      <div className={`nav-more${moreActive ? " active" : ""}`}>
        <Menu
          triggerClassName="menu-trigger"
          label="More destinations"
          trigger={<><MoreHorizontal size={16} strokeWidth={1.75} aria-hidden="true" /><span>More</span><ChevronDown className="chevron" size={13} aria-hidden="true" /></>}
          items={moreDestinations.map(({ path, label, icon: Icon }) => ({ label, to: path, icon: <Icon size={15} aria-hidden="true" />, active: location.pathname.startsWith(path) }))}
        />
      </div>
      <NavLink to={settingsDestination.path} className={({ isActive }) => `nav-link nav-bottom${isActive ? " active" : ""}`} title="Settings">
        <SettingsIcon size={16} strokeWidth={1.75} aria-hidden="true" />
        <span>Settings</span>
      </NavLink>
    </aside>
  );
}
