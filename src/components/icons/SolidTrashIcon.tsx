import React from 'react';

export interface SolidTrashIconProps {
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Crisp backgroundless solid trash-can silhouette (rounded handle, tapered lid,
 * tapered body with 3 transparent vertical cutout slots via `evenodd` fill-rule).
 */
export const SolidTrashIcon: React.FC<SolidTrashIconProps> = ({
  size = 12,
  className,
  style,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
    data-icon="solid-trash"
    className={className}
    style={{ display: 'inline-block', flexShrink: 0, ...style }}
  >
    {/* Lid + rounded hollow top handle */}
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M9.1 2C7.9 2 7 2.9 6.8 4.1L6.6 5.2H4.5C3.6 5.2 2.8 5.9 2.7 6.8L2.5 8H21.5L21.3 6.8C21.2 5.9 20.4 5.2 19.5 5.2H17.4L17.2 4.1C17 2.9 16.1 2 14.9 2H9.1ZM9.5 3.6H14.5C15 3.6 15.4 3.9 15.5 4.4L15.7 5.2H8.3L8.5 4.4C8.6 3.9 9 3.6 9.5 3.6Z"
    />
    {/* Tapered bin body with 3 transparent cutout slots */}
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M4.1 9.1H19.9L18.4 20.5C18.2 21.6 17.3 22.4 16.2 22.4H7.8C6.7 22.4 5.8 21.6 5.6 20.5L4.1 9.1ZM8.3 11.4C7.9 11.4 7.6 11.8 7.6 12.2L8.3 19.2C8.3 19.6 8.7 19.9 9.1 19.9C9.5 19.8 9.8 19.5 9.8 19.1L9.1 12.1C9.1 11.7 8.7 11.4 8.3 11.4ZM12 11.4C11.6 11.4 11.2 11.7 11.2 12.2V19.1C11.2 19.6 11.6 19.9 12 19.9C12.4 19.9 12.8 19.6 12.8 19.1V12.2C12.8 11.7 12.4 11.4 12 11.4ZM15.7 11.4C15.3 11.4 14.9 11.7 14.9 12.1L14.2 19.1C14.2 19.5 14.5 19.8 14.9 19.9C15.3 19.9 15.7 19.6 15.7 19.2L16.4 12.2C16.4 11.8 16.1 11.4 15.7 11.4Z"
    />
  </svg>
);
