import {createParentReportPdf, parentReportFilename} from './web/parent-report-pdf.mjs';
import {prepareReportFonts} from './parent-report-typefaces.mjs';

// The authenticated handler supplies a saved report and the current linked player's
// name. Only the four reviewed family fields cross the attachment boundary.
export async function createParentReportAttachment({playerName, report}) {
  const sections = [
    {heading: 'Match observations', text: report.observationSummary},
    {heading: 'Strengths', text: report.strengths},
    {heading: 'Training priority', text: report.trainingFocus},
    {heading: 'Next-game progress', text: report.checkId ? report.progress : 'Next-game progress is pending for this report.'}
  ];
  const blob = await createParentReportPdf({playerName, sections}, prepareReportFonts);
  return {bytes: new Uint8Array(await blob.arrayBuffer()), filename: parentReportFilename(playerName)};
}
