// PURPOSE: Verifies that the application shell mounts ProofDeskComponent.
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { App } from './app';
import { ProofDeskComponent } from './proof-desk/proof-desk.component';

@Component({
  selector: 'app-proof-desk',
  template: '',
})
class ProofDeskStub {}

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
    })
      .overrideComponent(App, {
        remove: { imports: [ProofDeskComponent] },
        add: { imports: [ProofDeskStub] },
      })
      .compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should mount the proof desk', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('app-proof-desk')).not.toBeNull();
  });
});
