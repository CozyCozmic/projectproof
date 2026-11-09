import { Component } from '@angular/core';
import { ProofDeskComponent } from './proof-desk/proof-desk.component';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [ProofDeskComponent],
  templateUrl: './app.html',
  styleUrls: ['./app.css']
})
export class App {
  title = 'ClientApp';
}