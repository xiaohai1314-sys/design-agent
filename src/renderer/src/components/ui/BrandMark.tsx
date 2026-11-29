import React from 'react'

/** 建筑几何轴测品牌标识（替代旧版单字母 Z） */
export const BrandMark: React.FC<{ className?: string }> = ({ className = 'w-6 h-6' }) => (
  <svg
    viewBox="0 0 28 28"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-label="Design Agent"
  >
    <rect width="28" height="28" rx="7" fill="#1F4E5F" />
    <path
      d="M14 5.5L21.5 9.8V18.2L14 22.5L6.5 18.2V9.8L14 5.5Z"
      stroke="#EBF3F5"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    <path
      d="M14 14L21.5 9.8M14 14L6.5 9.8M14 14V22.5"
      stroke="#9AC1CC"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="14" cy="14" r="1.7" fill="#FFFFFF" />
  </svg>
)
