import { LegalDocumentPage } from "./legal-document-page";
// The text lives in docs/legal so it can be reviewed as a document; this page only shows it.
import licences from "../../../../docs/legal/licences.md?raw";

export default function LicencesPage() {
  return <LegalDocumentPage source={licences} />;
}
