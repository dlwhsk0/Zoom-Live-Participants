import { useEffect } from "react";

export type ToastTone = "success" | "error";

/** 알림에 붙는 버튼 하나. "되돌리기" 처럼 방금 한 일을 무를 때 쓴다. */
export interface ToastAction {
	label: string;
	onClick: () => void;
}

export interface ToastState {
	/** 같은 문구가 연달아 떠도 다시 보이도록 매번 새 키를 준다. */
	key: number;
	tone: ToastTone;
	message: string;
	action?: ToastAction;
}

const AUTO_DISMISS_MS = 2600;
/** 버튼이 있으면 읽고 누를 시간을 더 준다. */
const ACTION_DISMISS_MS = 6000;

export default function Toast({
	toast,
	onDismiss,
}: {
	toast: ToastState | null;
	onDismiss: () => void;
}) {
	const key = toast?.key;
	const hasAction = Boolean(toast?.action);

	useEffect(() => {
		if (key === undefined) return;
		const timer = window.setTimeout(
			onDismiss,
			hasAction ? ACTION_DISMISS_MS : AUTO_DISMISS_MS,
		);
		return () => window.clearTimeout(timer);
	}, [key, hasAction, onDismiss]);

	if (!toast) return null;

	return (
		<div
			className={`toast toast--${toast.tone}`}
			role="status"
			aria-live="polite"
			onClick={onDismiss}
		>
			<span className="toast__mark" aria-hidden="true">
				{toast.tone === "success" ? "✓" : "!"}
			</span>
			{toast.message}
			{toast.action && (
				<button
					type="button"
					className="toast__action"
					onClick={() => toast.action?.onClick()}
				>
					{toast.action.label}
				</button>
			)}
		</div>
	);
}
