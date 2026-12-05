import React from 'react';
import { Home, Film, Tv, Bookmark, Languages } from 'lucide-react';

import '../styles/shell.css';

/**
 * Phone bottom dock. Languages lives here as well as in the desktop nav:
 * once the catalog's filter hub was replaced by category shelves, phones had
 * no way at all to reach the language collections (Tamil, Telugu, Hindi…).
 * Genres stay reachable through every section's "See all".
 */
export default function BottomNav({
  activeTab,
  onTabChange,
  watchlistCount = 0
}) {
  const items = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'movies', label: 'Movies', icon: Film },
    { id: 'series', label: 'Series', icon: Tv },
    { id: 'languages', label: 'Languages', icon: Languages },
    { id: 'watchlist', label: 'My List', icon: Bookmark }
  ];

  return (
    <nav className="vf-dock mobile-only" aria-label="Primary">
      <div className="vf-dock-inner">
        {items.map(({ id, label, icon: Icon }) => {
          const isActive = activeTab === id;
          return (
            <button
              key={id}
              className={`vf-dock-item ${isActive ? 'is-active' : ''}`}
              onClick={() => onTabChange(id)}
              aria-current={isActive ? 'page' : undefined}
              // Spoken as a sentence: the bare count badge would make the name "1My List".
              aria-label={id === 'watchlist' && watchlistCount > 0 ? `My List, ${watchlistCount} saved` : undefined}
            >
              <span className="vf-dock-icon">
                <Icon size={21} strokeWidth={isActive ? 2.3 : 1.9} />
                {id === 'watchlist' && watchlistCount > 0 && (
                  <span className="vf-dock-badge" aria-hidden="true">{watchlistCount > 99 ? '99+' : watchlistCount}</span>
                )}
              </span>
              <span className="vf-dock-label">{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
