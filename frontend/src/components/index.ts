/**
 * 组件公开面。
 *
 * ⚠ 页面代码可以从这里引，但 AppProviders 这类「每页都会加载」的模块必须
 * 直接引具体文件——从 barrel 引会把全部组件拖进每个入口的首包。
 */
export { Button, type ButtonProps, type ButtonSize, type ButtonVariant } from "./Button";
export { ConfirmAction, type ConfirmActionProps } from "./ConfirmAction";
export { Dialog, DialogClose, DialogPrimitive, type DialogProps } from "./Dialog";
export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPrimitive,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  type DropdownMenuItemProps,
  type DropdownMenuProps,
} from "./DropdownMenu";
export { Field, type FieldProps } from "./Field";
export { Skeleton, SkeletonText, type SkeletonProps } from "./Skeleton";
export { Spinner, type SpinnerProps } from "./Spinner";
export { StatusBadge, STATUS_LABEL, type StatusBadgeProps, type TaskStatus } from "./StatusBadge";
export {
  ToastProvider,
  useToast,
  useToastOptional,
  type ToastApi,
  type ToastOptions,
  type ToastVariant,
} from "./Toast";
export { Tooltip, TooltipProvider } from "./Tooltip";
