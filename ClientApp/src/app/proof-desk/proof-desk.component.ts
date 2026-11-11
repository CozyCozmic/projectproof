import { Component, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';


interface ReviewItem {
  where: string;
  problem: string;
  correction: string;
  why: string;
  confirm: boolean;
}

interface ProofFormat {
  job: string;
  client: string;
  project: string;
  proof: string;
  mustFix: ReviewItem[];
  consistency: ReviewItem[];
  clientReview: string[];
  coverPage: string[];
  checked: string;
}

@Component({
  selector: 'app-proof-desk',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './proof-desk.component.html',
  styleUrls: ['./proof-desk.component.css']
})
export class ProofDeskComponent {
  constructor(private cdr: ChangeDetectorRef) {}

  searchQuery: string = '';
  selectedFile: File | null = null;
  isLoading: boolean = false;
  statusMessage: string = '';
  proofResult: ProofFormat | null = null;
  rawJsonDump: string = '';

  onFileSelected(event: any) {
    const file = event.target.files[0];
    if (file) {
      this.selectedFile = file;
    }
  }

  
    
    async onSubmitProof() 
    {
        if (!this.selectedFile) {
          this.rawJsonDump = "Please select a PDF first.";
          return;
        }

        this.isLoading = true;
        this.proofResult = null;
        this.rawJsonDump = '';
        this.statusMessage = 'Reading PDF in browser...';

        console.log('[Proof Desk] 1. Started');

      try {
        const formData = new FormData();
        formData.append("file", this.selectedFile);
            let fileBase64 = '';
            let fileName = '';

        if (this.selectedFile) {
          const reader = new FileReader();

          console.log('[Proof Desk] 2. PDF reading complete');
          /*
        fileBase64 = await new Promise<string>((resolve, reject) => {
            reader.onload = () => {
            console.log('[Proof Desk] 2. PDF reading complete');
            this.statusMessage = 'Preparing upload...';

            const result = reader.result as string;
            resolve(result.split(',')[1]);
            };

            reader.onerror = () => reject(reader.error);

            reader.readAsDataURL(this.selectedFile as Blob);
        });

        fileName = this.selectedFile.name;
        }
        */
        }
            console.log('[Proof Desk] 3. Sending request');
            this.statusMessage = 'Sending PDF to backend...';

              const response = await fetch('http://localhost:5102/api/proof', {
                method: 'POST',
                //headers: {'Content-Type': 'application/json'},
                body: formData
                /*JSON.stringify({
                    question: this.searchQuery || '',
                    fileBase64,
                    fileName
                })
                */
              });
     
            console.log('[Proof Desk] 4. Backend responded:', response.status);
            this.statusMessage = 'Receiving Claude results...';

            const data = await response.json();

            console.log('[Proof Desk] 5. JSON successfully parsed:', data);

            if (!response.ok) {
            throw new Error(data.detail || data.title || 'Failed to process PDF');
            }

            if (!data.result) {
            throw new Error('Claude returned no structured results.');
            }

            //this.proofResult = data.result;
        this.rawJsonDump = JSON.stringify(data, null, 2);
            console.log('[Proof Desk] 6. Results assigned to Angular');

        } catch (error: any) {
            console.error('[Proof Desk] ERROR:', error);
            this.rawJsonDump = 'Error: ' + error.message;

        } finally 
        {
            console.log('[Proof Desk] 7. FINALLY REACHED, stopping spinner');

            this.isLoading = false;
            this.statusMessage = '';

            this.cdr.detectChanges();

            console.log('[Proof Desk] Loading state:', this.isLoading);
        }
    }


}
