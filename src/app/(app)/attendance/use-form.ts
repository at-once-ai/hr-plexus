"use client";

import { useFormAction } from "../../form-tools";
import type { AttendanceActionState } from "./actions";

const INIT: AttendanceActionState = {};

export function useAttendanceForm(
  action: (state: AttendanceActionState, data: FormData) => Promise<AttendanceActionState>,
  options?: { reset?: boolean },
) {
  return useFormAction<AttendanceActionState>(action, INIT, (state) => !!state.ok, options);
}
