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
  
  // 1. Add this new variable to hold the raw text dump
  rawJsonDump: string = '';

  onFileSelected(event: any) {
    const file = event.target.files[0];
    if (file) {
      this.selectedFile = file;
    }
  }

  // 2. Make the function async and use your fetch logic
  async onSubmitProof() {
    this.isLoading = true;
    this.rawJsonDump = ''; // Clear previous results

    try {
      // Note: You may need to change "/api/proof" to "http://localhost:5000/api/proof" 
      // if your C# backend is running on a different port than Angular.
      const response = await fetch("http://localhost:5102/api/proof", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        // Using searchQuery as the dummy question input for testing
        body: JSON.stringify({ 
            question: this.searchQuery || "Job: 1234. Client: Test Client. Project: Menu Update. Proof: 1. Text to proof: Appetizers - Salmon Rilettes $15." 
        })
      });
      
      const data = await response.json();
      
      // Dump the raw JSON into our new variable with 2-space formatting
      this.rawJsonDump = JSON.stringify(data, null, 2);
      
    } catch (error: any) {
      this.rawJsonDump = "Error: " + error.message;
    } finally {
      // Stop the loading spinner whether it succeeds or fails
      this.isLoading = false; 
    }
  }
}