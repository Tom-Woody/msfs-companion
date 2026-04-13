import { create } from "zustand";
import { type FcuAxisMode } from "@sim/shared";

type FcuField = "speed" | "heading" | "altitude" | "verticalSpeed" | "com1Active" | "com1Standby";

interface FcuUiState {
  speedDraft: string;
  speedMode: FcuAxisMode;
  headingDraft: string;
  headingMode: FcuAxisMode;
  altitudeDraft: string;
  altitudeMode: FcuAxisMode;
  altitudeStepFeet: 100 | 1000;
  verticalSpeedDraft: string;
  verticalSpeedMode: FcuAxisMode;
  com1ActiveDraft: string;
  com1StandbyDraft: string;
  setDraft: (field: FcuField, value: string) => void;
  setMode: (field: Exclude<FcuField, "com1Active" | "com1Standby">, mode: FcuAxisMode) => void;
  setCom1Field: (field: "com1Active" | "com1Standby", value: string) => void;
  setAltitudeStepFeet: (stepFeet: 100 | 1000) => void;
}

export const useFcuUiStore = create<FcuUiState>((set) => ({
  speedDraft: "220",
  speedMode: "managed",
  headingDraft: "320",
  headingMode: "selected",
  altitudeDraft: "32000",
  altitudeMode: "selected",
  altitudeStepFeet: 100,
  verticalSpeedDraft: "1500",
  verticalSpeedMode: "selected",
  com1ActiveDraft: "118.000",
  com1StandbyDraft: "121.500",
  setDraft: (field, value) => {
    switch (field) {
      case "speed":
        set({ speedDraft: value });
        return;
      case "heading":
        set({ headingDraft: value });
        return;
      case "altitude":
        set({ altitudeDraft: value });
        return;
      case "verticalSpeed":
        set({ verticalSpeedDraft: value });
        return;
      case "com1Active":
        set({ com1ActiveDraft: value });
        return;
      case "com1Standby":
        set({ com1StandbyDraft: value });
        return;
    }
  },
  setMode: (field, mode) => {
    switch (field) {
      case "speed":
        set({ speedMode: mode });
        return;
      case "heading":
        set({ headingMode: mode });
        return;
      case "altitude":
        set({ altitudeMode: mode });
        return;
      case "verticalSpeed":
        set({ verticalSpeedMode: mode });
        return;
    }
  },
  setCom1Field: (field, value) => {
    if (field === "com1Active") {
      set({ com1ActiveDraft: value });
      return;
    }

    set({ com1StandbyDraft: value });
  },
  setAltitudeStepFeet: (stepFeet) => {
    set({ altitudeStepFeet: stepFeet });
  },
}));
