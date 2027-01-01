// 채용(ATS) 공개 창구(PRD 5.2). 화면 부품에서 쓰는 이름표는 ./client에서 가져온다.
export {
  applicantBoard,
  applicantNeighbors,
  applicantPage,
  listApplicants,
  moveApplicants,
  undoMove,
  viewApplicant,
} from "./applicants";
export { CareerIntake, clientKey, purgeUnconfirmedApplications } from "./applications";
export {
  assignInterviewers,
  changeInterviewer,
  confirmChange,
  confirmItems,
  endAssignment,
  interviewAlerts,
  interviewerDirectory,
  type Staff,
  setPostingInterviewers,
} from "./interviewers";
export {
  applicantInterviews,
  deleteTemplate,
  interviewPlan,
  listTemplates,
  myInterviewCount,
  myInterviews,
  openEvaluation,
  PlanConfirm,
  type PlanEffect,
  saveDraft,
  saveTemplate,
  setInterviewPlan,
  submitEvaluation,
  viewInterview,
} from "./interviews";
export {
  addPhoto,
  normalizePicture,
  type PictureKind,
  readBrand,
  requireBrandEditor,
  requireCoverEditor,
  setBrand,
  setCover,
  setLogo,
  setPhotos,
  viewPicture,
} from "./looks";
export {
  noticeDesk,
  noticeTemplates,
  recordDirectNotice,
  saveNoticeTemplate,
  sendNotices,
} from "./notices";
export { postingHead } from "./overview";
export {
  hoursDesk,
  InterviewLink,
  keepsHours,
  myInterviewTimes,
  proposeTimes,
  saveHours,
  scheduleDesk,
} from "./schedules";
export {
  AtsError,
  atsAccess,
  createPosting,
  deleteDraft,
  listPostings,
  movePosting,
  newPosting,
  type PostingInput,
  type PostingStep,
  retentionSetting,
  setCareer,
  setRetention,
  updatePosting,
  viewPosting,
} from "./service";
export { setStages, stageEditor } from "./stages";
