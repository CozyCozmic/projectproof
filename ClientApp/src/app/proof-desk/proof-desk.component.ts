import { Component } from '@angular/core';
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
  searchQuery: string = '';
  selectedFile: File | null = null;
  isLoading: boolean = false;
  proofResult: ProofFormat | null = null;

  onFileSelected(event: any) {
    const file = event.target.files[0];
    if (file) {
      this.selectedFile = file;
    }
  }

  onSubmitProof() {
    if (!this.selectedFile) return;
    this.isLoading = true;
    console.log('Ready to send file to /api/proof:', this.selectedFile.name);
  }
}