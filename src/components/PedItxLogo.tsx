import React from 'react';

interface PedItxLogoProps {
  className?: string;
}

export const PedItxLogo: React.FC<PedItxLogoProps> = ({ className = 'w-7 h-7' }) => (
  <svg
    viewBox="0 0 32 32"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    {/* Geometric PX monogram optically centered in a 20×20 studio grid */}
    <path
      d="M6 6H18C22.4183 6 26 9.58172 26 14C26 18.4183 22.4183 22 18 22H12.5V17.2H17.5C19.433 17.2 21 15.7673 21 14C21 12.2327 19.433 10.8 17.5 10.8H11V26H6V6Z"
      fill="#F4F4F5"
    />
    {/* Precision diagonal tail referencing PeDitX */}
    <path d="M16.2 21.8H20.9L26 26H21.1L16.2 21.8Z" fill="#71717A" />
    {/* Minimal studio signal/record LED dot inside counter */}
    <circle cx="17.25" cy="14" r="2" fill="#E5484D" />
  </svg>
);
